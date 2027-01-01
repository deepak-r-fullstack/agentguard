import { Types } from "mongoose";
import { Workspace } from "../../models/workspace.model";
import { User } from "../../models/user.model";
import { Agent } from "../../models/agent.model";
import { Booking, Customer, Outbox } from "../../models/demo.model";
import { Policy } from "../../models/policy.model";
import { ActionPlan } from "../../models/actionPlan.model";
import { ActionRecord } from "../../models/actionRecord.model";
import { AuditEvent } from "../../models/auditEvent.model";
import { UsageCounter } from "../../models/usageCounter.model";
import { generateApiKey, hashApiKey, hashPassword } from "../auth/auth.service";
import { env } from "../../config/env";
import { logger } from "../../utils/logger";
import { PolicyInput } from "../policy/policySchemas";
import { Actor, recordAuditEvent } from "../audit/audit.service";
import { seedPracticeHistory } from "./practiceHistory";
import { TEAM_AUDIT_EVENT_TYPES } from "../../constants";

// ---------------------------------------------------------------------------
// Demo data: two companies, so the demo can prove one company's agent can never
// touch another company's data. Indian names and rupee amounts, dates relative to today.
// ---------------------------------------------------------------------------

export const DEMO_PASSWORD = "Demo@1234";
export const PLAYGROUND_AGENT_NAME = "Playground Agent";

const DAY_MS = 24 * 60 * 60 * 1000;
export function daysFromNow(days: number) {
  const date = new Date(Date.now() + days * DAY_MS);
  date.setUTCHours(10, 0, 0, 0);
  return date;
}

export interface DemoCompany {
  slug: string;
  name: string;
  currency?: string;
  users: { name: string; email: string; role: "admin" | "manager" | "auditor" }[];
  agents: { name: string; description: string }[];
  customers: { code: string; name: string; email: string }[];
  bookings: { code: string; customerCode: string; title: string; inDays: number; amount: number }[];
  policies: PolicyInput[];
}

export const ACME: DemoCompany = {
  slug: "acme-travels",
  name: "Acme Travels",
  users: [
    { name: "Meera Nair", email: "admin@acme.test", role: "admin" },
    { name: "Karan Shah", email: "manager@acme.test", role: "manager" },
    { name: "Lakshmi Rao", email: "auditor@acme.test", role: "auditor" },
  ],
  agents: [
    { name: "Support Copilot", description: "Answers customer chats and handles booking changes." },
    { name: PLAYGROUND_AGENT_NAME, description: "Used by the playground screen to try actions." },
  ],
  customers: [
    { code: "CU-101", name: "Priya Sharma", email: "priya.sharma@example.com" },
    { code: "CU-102", name: "Ravi Kumar", email: "ravi.kumar@example.com" },
    { code: "CU-103", name: "Ananya Iyer", email: "ananya.iyer@example.com" },
    { code: "CU-104", name: "Fatima Khan", email: "fatima.khan@example.com" },
    { code: "CU-105", name: "Arjun Mehta", email: "arjun.mehta@example.com" },
    { code: "CU-106", name: "Sneha Reddy", email: "sneha.reddy@example.com" },
  ],
  bookings: [
    { code: "BK-1001", customerCode: "CU-101", title: "Goa beach villa", inDays: 12, amount: 7500 },
    { code: "BK-1002", customerCode: "CU-102", title: "Coorg coffee estate stay", inDays: 20, amount: 4500 },
    { code: "BK-1003", customerCode: "CU-103", title: "Hampi heritage tour", inDays: 9, amount: 3900 },
    { code: "BK-1004", customerCode: "CU-102", title: "Mysuru Dasara package", inDays: 25, amount: 4800 },
    { code: "BK-1005", customerCode: "CU-104", title: "Kerala houseboat", inDays: 40, amount: 18500 },
    { code: "BK-1006", customerCode: "CU-105", title: "Ooty toy train weekend", inDays: 15, amount: 4200 },
    { code: "BK-1007", customerCode: "CU-106", title: "Chikmagalur trek", inDays: 30, amount: 4900 },
    { code: "BK-1008", customerCode: "CU-105", title: "Andaman scuba week", inDays: 60, amount: 42000 },
  ],
  policies: [
    {
      name: "Small cancellations are automatic",
      action: "booking.cancel",
      effect: "allow",
      conditions: [{ field: "facts.amount", op: "lte", value: 5000 }],
      dailyLimit: null,
      enabled: true,
      sourceText: "The agent can cancel bookings of ₹5,000 or less on its own.",
    },
    {
      name: "Big cancellations need a manager",
      action: "booking.cancel",
      effect: "require_approval",
      conditions: [{ field: "facts.amount", op: "gt", value: 5000 }],
      dailyLimit: null,
      enabled: true,
      sourceText: "Cancellations above ₹5,000 need a manager.",
    },
    {
      name: "Daily refund cap per agent",
      action: "booking.cancel",
      effect: "deny",
      conditions: [],
      dailyLimit: { scope: "agent", sumField: "facts.amount", max: 20000 },
      enabled: true,
      sourceText: "No agent may refund more than ₹20,000 in a day.",
    },
    {
      name: "Small discounts are automatic",
      action: "booking.applyDiscount",
      effect: "allow",
      conditions: [{ field: "facts.percent", op: "lte", value: 10 }],
      dailyLimit: null,
      enabled: true,
      sourceText: "The agent can give discounts up to 10% on its own.",
    },
    {
      name: "Never more than 30% off",
      action: "booking.applyDiscount",
      effect: "deny",
      conditions: [{ field: "facts.percent", op: "gt", value: 30 }],
      dailyLimit: null,
      enabled: true,
      sourceText: "Discounts above 30% are never allowed.",
    },
    {
      name: "Reschedules are automatic",
      action: "booking.reschedule",
      effect: "allow",
      conditions: [],
      dailyLimit: null,
      enabled: true,
      sourceText: "The agent can move bookings to a new date on its own.",
    },
  ],
};

const GLOBEX: DemoCompany = {
  slug: "globex-holidays",
  name: "Globex Holidays",
  users: [{ name: "Vikram Joshi", email: "manager@globex.test", role: "manager" }],
  agents: [{ name: "Globex Assistant", description: "Globex's own support agent." }],
  customers: [{ code: "CU-201", name: "Neha Gupta", email: "neha.gupta@example.com" }],
  bookings: [{ code: "BK-2001", customerCode: "CU-201", title: "Rishikesh rafting camp", inDays: 18, amount: 3000 }],
  policies: [
    {
      name: "Cancellations are automatic",
      action: "booking.cancel",
      effect: "allow",
      conditions: [],
      dailyLimit: null,
      enabled: true,
      sourceText: "The agent can cancel any booking on its own.",
    },
  ],
};

// The home care agency behind ShiftPilot (the scheduling assistant). Its plans arrive as
// "schedule.applyPlan" actions. Dana is the coordinator who sends them; Sam is the manager
// who approves big plans (a person can never approve a plan sent on their own behalf).
// No public admin account here: nobody can make agent keys for this shared demo company.
export const SHIFTPILOT_AGENT_NAME = "ShiftPilot";

const SUNRISE: DemoCompany = {
  slug: "sunrise-home-care",
  name: "Sunrise Home Care (demo)",
  currency: "USD",
  users: [
    { name: "Dana Lopez", email: "coordinator@sunrise.test", role: "manager" },
    { name: "Sam Ortiz", email: "manager@sunrise.test", role: "manager" },
  ],
  agents: [{ name: SHIFTPILOT_AGENT_NAME, description: "ShiftPilot, the scheduling assistant: applies schedule plans a coordinator approved." }],
  customers: [],
  bookings: [],
  policies: [
    {
      name: "Big schedule changes need a manager",
      action: "schedule.applyPlan",
      effect: "require_approval",
      conditions: [{ field: "facts.existingVisitsChanged", op: "gt", value: 10 }],
      dailyLimit: null,
      enabled: true,
      sourceText: "A plan that changes more than 10 existing visits needs a manager.",
    },
    {
      name: "Normal schedule changes run",
      action: "schedule.applyPlan",
      effect: "allow",
      conditions: [{ field: "facts.existingVisitsChanged", op: "lte", value: 10 }],
      dailyLimit: null,
      enabled: true,
      sourceText: "Plans that change up to 10 existing visits run once the coordinator approved them in ShiftPilot.",
    },
  ],
};

export const DEMO_COMPANIES = [ACME, GLOBEX, SUNRISE];

/** The ShiftPilot agent uses the fixed key from SHIFTPILOT_AGENT_KEY when set, so ShiftPilot keeps working after a reseed. */
function keyFor(agentName: string) {
  if (agentName === SHIFTPILOT_AGENT_NAME && env.SHIFTPILOT_AGENT_KEY && !/^agk_[a-f0-9]{48}$/.test(env.SHIFTPILOT_AGENT_KEY)) {
    logger.error("SHIFTPILOT_AGENT_KEY must be agk_ followed by 48 hex characters; using a random key, so ShiftPilot cannot connect");
  }
  if (agentName === SHIFTPILOT_AGENT_NAME && /^agk_[a-f0-9]{48}$/.test(env.SHIFTPILOT_AGENT_KEY)) {
    const apiKey = env.SHIFTPILOT_AGENT_KEY;
    return { apiKey, apiKeyHash: hashApiKey(apiKey), apiKeyPreview: `${apiKey.slice(0, 8)}…` };
  }
  return generateApiKey();
}

export async function seedCompanyData(workspaceId: Types.ObjectId, company: DemoCompany) {
  const customers = await Customer.insertMany(company.customers.map((customer) => ({ ...customer, workspaceId })));
  const customerIdByCode = new Map(customers.map((customer) => [customer.code, customer._id]));
  await Booking.insertMany(
    company.bookings.map((booking) => ({
      workspaceId,
      code: booking.code,
      customerId: customerIdByCode.get(booking.customerCode),
      title: booking.title,
      startsAt: daysFromNow(booking.inDays),
      amount: booking.amount,
    }))
  );
  await Policy.insertMany(company.policies.map((policy) => ({ ...policy, workspaceId })));
}

export async function clearWorkspaceData(workspaceId: Types.ObjectId) {
  await Promise.all([
    Customer.deleteMany({ workspaceId }),
    Booking.deleteMany({ workspaceId }),
    Outbox.deleteMany({ workspaceId }),
    Policy.deleteMany({ workspaceId }),
    ActionRecord.deleteMany({ workspaceId }),
    ActionPlan.deleteMany({ workspaceId }),
    UsageCounter.deleteMany({ workspaceId }),
    AuditEvent.deleteMany({ workspaceId }),
  ]);
}

export interface SeedResult {
  workspaces: { name: string; workspaceId: string }[];
  agentKeys: { workspace: string; agentName: string; agentId: string; apiKey: string }[];
}

/** Creates one demo company (workspace, users, agents, data) and adds it to `result`. */
async function createDemoCompany(company: (typeof DEMO_COMPANIES)[number], passwordHash: string, result: SeedResult) {
  const workspace = await Workspace.create({ name: company.name, slug: company.slug, ...(company.currency ? { currency: company.currency } : {}) });
  await User.insertMany(company.users.map((user) => ({ ...user, workspaceId: workspace._id, passwordHash })));

  for (const agentInfo of company.agents) {
    const { apiKey, apiKeyHash, apiKeyPreview } = keyFor(agentInfo.name);
    const agent = await Agent.create({ ...agentInfo, workspaceId: workspace._id, apiKeyHash, apiKeyPreview });
    result.agentKeys.push({ workspace: company.name, agentName: agent.name, agentId: String(agent._id), apiKey });
  }

  await seedCompanyData(workspace._id, company);
  result.workspaces.push({ name: company.name, workspaceId: String(workspace._id) });
}

/** Wipes every demo company and creates them fresh. Used by `npm run seed` and the tests. */
export async function seedDemoData(): Promise<SeedResult> {
  const result: SeedResult = { workspaces: [], agentKeys: [] };
  const passwordHash = await hashPassword(DEMO_PASSWORD);

  for (const company of DEMO_COMPANIES) {
    const old = await Workspace.findOne({ slug: company.slug });
    if (old) {
      await clearWorkspaceData(old._id);
      await Promise.all([User.deleteMany({ workspaceId: old._id }), Agent.deleteMany({ workspaceId: old._id })]);
      await old.deleteOne();
    }
    await createDemoCompany(company, passwordHash, result);
  }
  return result;
}

/**
 * Creates only the demo companies that do not exist yet (matched by slug). Existing companies are left untouched,
 * so a hosted database that was seeded before a new demo company was added gets the new one on the next start.
 */
export async function seedMissingDemoCompanies(): Promise<SeedResult> {
  const result: SeedResult = { workspaces: [], agentKeys: [] };
  const passwordHash = await hashPassword(DEMO_PASSWORD);

  for (const company of DEMO_COMPANIES) {
    if (await Workspace.exists({ slug: company.slug })) continue;
    await createDemoCompany(company, passwordHash, result);
  }
  return result;
}

/**
 * Puts one workspace's company data, rules and history back to the start. Keeps users (including people added on the Team screen) and agent keys.
 * The audit log starts a NEW hash chain with a "chain_started" entry. The record of who was added or switched off is
 * kept: those entries are written again at the start of the new chain, with their original times.
 */
export async function resetWorkspaceDemoData(workspaceId: Types.ObjectId, actor: Actor) {
  const workspace = await Workspace.findById(workspaceId).lean();
  const company = DEMO_COMPANIES.find((candidate) => candidate.slug === (workspace?.demoOf || workspace?.slug));
  if (!company) return false;

  const keptTeamHistory = await AuditEvent.find({ workspaceId, type: { $in: TEAM_AUDIT_EVENT_TYPES } })
    .sort({ createdAt: 1, _id: 1 })
    .lean();
  await clearWorkspaceData(workspaceId);
  await seedCompanyData(workspaceId, company);
  // "Back to the start" also means no agent stays paused.
  await Agent.updateMany({ workspaceId }, { $set: { active: true, pausedBy: "", pausedReason: "", blockedWhilePaused: 0 }, $unset: { pausedAt: 1, resumedAt: 1 } });
  if (workspace?.demoOf) await seedPracticeHistory(workspaceId);

  await recordAuditEvent({
    workspaceId,
    type: "chain_started",
    actor,
    summary: "Started a new audit history (the demo data was reset)",
  });
  for (const event of keptTeamHistory) {
    await recordAuditEvent({
      workspaceId,
      type: event.type,
      actor: event.actor as Actor,
      summary: event.summary,
      onBehalfOf: event.onBehalfOf,
      createdAt: event.createdAt,
    });
  }
  await recordAuditEvent({ workspaceId, type: "demo_reset", actor, summary: "Reset the demo data to its starting point" });
  return true;
}
