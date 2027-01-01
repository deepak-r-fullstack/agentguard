import crypto from "crypto";
import { FilterQuery, Types } from "mongoose";
import { MAX_PRACTICE_COPIES, PRACTICE_COPY_HOURS } from "../../constants";
import { NotFoundError, UnauthorizedError } from "../../helpers/errors";
import { ActionRecord } from "../../models/actionRecord.model";
import { Agent } from "../../models/agent.model";
import { User, UserDoc } from "../../models/user.model";
import { Workspace, WorkspaceDoc } from "../../models/workspace.model";
import { createSession, generateApiKey, isUserActive } from "../auth/auth.service";
import { GUIDED_BOOKING_JOURNEY } from "../replay/guidedJourney.service";
import { ACME, clearWorkspaceData, seedCompanyData } from "./demo.service";
import { seedPracticeHistory } from "./practiceHistory";

// ---------------------------------------------------------------------------
// Practice copies. Everyone who pressed "Try the demo" used to share ONE company, so the first visitor to cancel a
// booking (or to use up the daily refund limit, or to change a rule) broke the demo for the next one. Now each
// visitor gets their own copy of the demo company: its own people, agents, bookings, rules, limits and history.
//
// A copy is an ordinary workspace, so everything that keeps companies apart also keeps visitors apart.
// The browser keeps a random visitor id; the same id always comes back to the same copy, whichever demo person the
// visitor signs in as. Copies are deleted 48 hours after the last sign-in.
//
// Only Acme is copied. Sunrise stays shared, because ShiftPilot sends its plans there. Signing in with an email and a
// password still opens the main Acme company, where Slack approvals are connected.
// ---------------------------------------------------------------------------

export const PRACTICE_ACCOUNTS = ACME.users.map((user) => user.email) as [string, ...string[]];

type PracticeWorkspace = WorkspaceDoc & { _id: Types.ObjectId };

const newExpiry = () => new Date(Date.now() + PRACTICE_COPY_HOURS * 60 * 60 * 1000);

// Only a fingerprint of the visitor id is stored, like the agent keys.
const slugFor = (visitorId: string) => `acme-practice-${crypto.createHash("sha256").update(visitorId.toLowerCase()).digest("hex").slice(0, 32)}`;

// Emails are unique across all companies, so each copy's people get their own: manager+<copy id>@acme.test.
const copyEmail = (email: string, workspaceId: Types.ObjectId) => email.replace("@", `+${String(workspaceId).slice(-8)}@`);

// Not a real hash, so no password can ever match: the people in a copy are only reached with the visitor id.
const NO_PASSWORD = "practice-copy-has-no-password";

function isDuplicateKeyError(err: unknown): boolean {
  return typeof err === "object" && err !== null && (err as { code?: number }).code === 11000;
}

async function deleteCopyData(workspaceId: Types.ObjectId) {
  await clearWorkspaceData(workspaceId);
  await Promise.all([User.deleteMany({ workspaceId }), Agent.deleteMany({ workspaceId })]);
}

/** Deletes one expired copy. Returns false when there is none. */
async function deleteOneExpired(filter: FilterQuery<PracticeWorkspace> = {}) {
  // Taking the name away first means a returning visitor gets a fresh copy, never one that is half deleted. If the
  // server stops in the middle, the copy is still marked as expired and the next run finishes the job.
  const expired = await Workspace.findOne({ ...filter, demoOf: { $exists: true }, demoExpiresAt: { $lte: new Date() } }).select("_id").lean();
  if (!expired) return false;
  const claimed = await Workspace.updateOne(
    { _id: expired._id, demoExpiresAt: { $lte: new Date() } },
    { $set: { slug: `expired-${expired._id}` } }
  );
  if (!claimed.matchedCount) return true; // the visitor came back at this very moment; leave it alone
  await deleteCopyData(expired._id);
  await Workspace.deleteOne({ _id: expired._id });
  return true;
}

/** Background job: see loaders/maintenance. */
export async function deleteExpiredPracticeCopies() {
  let deleted = 0;
  while (deleted < MAX_PRACTICE_COPIES && (await deleteOneExpired())) deleted += 1;
  return deleted;
}

// Finds the visitor's live copy and keeps it for another 48 hours.
function findLiveCopy(filter: FilterQuery<PracticeWorkspace>) {
  return Workspace.findOneAndUpdate(
    { ...filter, demoOf: ACME.slug, demoExpiresAt: { $gt: new Date() } },
    { $set: { demoExpiresAt: newExpiry() } },
    { new: true }
  ).lean<PracticeWorkspace>();
}

async function createCopy(slug: string): Promise<PracticeWorkspace | null> {
  const workspaceId = new Types.ObjectId();
  try {
    await Promise.all([
      User.insertMany(ACME.users.map((user) => ({ ...user, email: copyEmail(user.email, workspaceId), workspaceId, passwordHash: NO_PASSWORD }))),
      Agent.insertMany(
        ACME.agents.map((agent) => {
          const { apiKeyHash, apiKeyPreview } = generateApiKey(); // an admin makes a key they can see on the Agents screen
          return { ...agent, workspaceId, apiKeyHash, apiKeyPreview };
        })
      ),
      seedCompanyData(workspaceId, ACME),
    ]);
    await seedPracticeHistory(workspaceId);
    // The workspace comes last: it is only findable once everything in it is ready.
    const workspace = await Workspace.create({ _id: workspaceId, name: ACME.name, slug, demoOf: ACME.slug, demoExpiresAt: newExpiry(), safetyStop: { enabled: true } });
    return workspace.toObject() as PracticeWorkspace;
  } catch (err) {
    await deleteCopyData(workspaceId);
    // Two identical clicks at the same instant: the unique slug lets one in, and the other uses that copy.
    if (isDuplicateKeyError(err)) return findLiveCopy({ slug });
    throw err;
  }
}

// A link to one action (from AgentReplay, for example) has to open the company that action belongs to. That is only
// allowed for the main demo company and for guided-demo journeys, whose recordings are public practice data.
async function findCompanyOfLinkedAction(actionId?: string): Promise<PracticeWorkspace | null> {
  if (!actionId) return null;
  const action = await ActionRecord.findById(actionId).select("workspaceId demoJourney").lean();
  if (!action) return null;
  const main = await Workspace.findOne({ _id: action.workspaceId, slug: ACME.slug }).lean<PracticeWorkspace>();
  if (main) return main;
  return action.demoJourney === GUIDED_BOOKING_JOURNEY ? findLiveCopy({ _id: action.workspaceId }) : null;
}

async function findOrCreateCopy(visitorId: string): Promise<PracticeWorkspace> {
  const slug = slugFor(visitorId);
  const existing = await findLiveCopy({ slug });
  if (existing) return existing;
  await deleteOneExpired({ slug });
  const created = (await Workspace.countDocuments({ demoOf: { $exists: true } })) < MAX_PRACTICE_COPIES ? await createCopy(slug) : null;
  // The demo is full: share the main company rather than turning the visitor away.
  const workspace = created || (await Workspace.findOne({ slug: ACME.slug }).lean<PracticeWorkspace>());
  if (!workspace) throw new NotFoundError("The demo is being set up. Please try again in a minute.");
  return workspace;
}

export async function signInToPracticeCopy(input: { email: string; visitorId: string; actionId?: string }) {
  const workspace = (await findCompanyOfLinkedAction(input.actionId)) || (await findOrCreateCopy(input.visitorId));
  const email = workspace.demoOf ? copyEmail(input.email, workspace._id) : input.email;
  const user = await User.findOne({ workspaceId: workspace._id, email }).lean<UserDoc>();
  if (!user) throw new NotFoundError("That demo account was not found. Please try another one.");
  if (!isUserActive(user)) throw new UnauthorizedError("This account was turned off on the Team screen. Sign in as Meera Nair, Admin, to turn it on again.");
  return createSession(user);
}
