import { FilterQuery, Types } from "mongoose";
import { ActionStatus, Decision, INTERRUPTED_ACTION_TIMEOUT_MS, PlanStatus } from "../../constants";
import { AppError, BadRequestError, ConflictError, ForbiddenError, NotFoundError } from "../../helpers/errors";
import { ActionPlan, ActionPlanDoc } from "../../models/actionPlan.model";
import { ActionRecord, ActionRecordDoc } from "../../models/actionRecord.model";
import { logger, serializeError } from "../../utils/logger";
import { assertAgentMayAct, assertAgentNotPaused } from "../agents/agentPause.service";
import { stopAfterRefusals, stopIfTooBusy } from "../agents/safetyStop.service";
import { approvalDeadline, EXPIRED_MESSAGE, getApprovalExpiryHours } from "../approvals/approvalExpiry.service";
import { Actor, canonicalJson, recordAuditEvent, SYSTEM_ACTOR } from "../audit/audit.service";
import { LimitReservation, releaseLimitReservations, releaseUnusedReservations } from "../policy/dailyLimit.service";
import { notifyPlanDecided, notifyPlanWaiting } from "../slack/slack.service";
import { actionRegistry } from "./actionRegistry";
import { agentActor, AgentIdentity, checkRequest, describeForAgent, isDuplicateKeyError, runPlanStep, safeErrorMessage, toActionDto, undoRecord } from "./guard.service";

// ---------------------------------------------------------------------------
// Plans: an agent asks for several actions as ONE request ("move the booking, give 10% off, tell the customer").
//   1. Every step is checked by the same rules as a single action, with the daily limits added up across the steps.
//      The strictest answer decides for the whole plan: one refused step refuses it all, and nothing has happened yet.
//   2. A person approves once, for everything they can read on one card.
//   3. The steps run in order. If one fails, the steps before it are undone in reverse order (this is the Saga pattern).
//      So a plan is never left half done: it is done, or put back, or clearly marked for a person to look at.
//   4. Undo puts the whole plan back.
// A step that cannot be undone (an email) may only be the last one. Otherwise a later failure could not be put back.
// Every step is an ordinary ActionRecord, so its facts, audit entries and undo data are the same as anywhere else.
// ---------------------------------------------------------------------------

export interface PlanRequestInput {
  title: string;
  reason?: string;
  onBehalfOf: string;
  idempotencyKey: string;
  steps: { action: string; params: Record<string, unknown>; reason?: string }[];
}

type PlanWithSteps = { plan: ActionPlanDoc; steps: ActionRecordDoc[] };

const STRICTNESS: Record<Decision, number> = { allow: 0, require_approval: 1, deny: 2 };

const canBeUndone = (step: Pick<ActionRecordDoc, "action">) => Boolean(actionRegistry[step.action]?.undo);

function loadSteps(plan: Pick<ActionPlanDoc, "_id" | "workspaceId">) {
  return ActionRecord.find({ workspaceId: plan.workspaceId, "plan.id": plan._id }).sort({ "plan.step": 1 }).lean<ActionRecordDoc[]>();
}

async function withSteps(plan: ActionPlanDoc): Promise<PlanWithSteps> {
  return { plan, steps: await loadSteps(plan) };
}

// Same rule as for single actions: a key that comes back must mean the same request.
function samePlan(plan: ActionPlanDoc, input: PlanRequestInput) {
  const asked = (steps: { action?: string | null; params?: unknown }[]) => canonicalJson(steps.map(({ action, params }) => ({ action, params })));
  if (asked(plan.steps) !== asked(input.steps) || plan.onBehalfOf !== input.onBehalfOf) {
    throw new ConflictError("This idempotency key was already used for a different plan or person.");
  }
  return withSteps(plan);
}

function assertLastStepOnly(steps: PlanRequestInput["steps"]) {
  const permanent = steps.findIndex((step) => actionRegistry[step.action] && !actionRegistry[step.action].undo);
  if (permanent === -1 || permanent === steps.length - 1) return;
  const label = actionRegistry[steps[permanent].action].label;
  throw new BadRequestError(
    `Step ${permanent + 1} ("${label}") cannot be undone, so it must be the last step. Then a failure can always be put back. Only one such step fits in a plan.`
  );
}

// Changes every step that has not run yet, and gives its daily-limit room back.
async function closeWaitingSteps(plan: ActionPlanDoc, status: ActionStatus, changes: Record<string, unknown> = {}) {
  for (const step of await loadSteps(plan)) {
    const closed = await ActionRecord.findOneAndUpdate({ _id: step._id, workspaceId: plan.workspaceId, status: "planned" }, { $set: { ...changes, status } }).lean();
    if (closed) await releaseLimitReservations(step);
  }
}

// Moves a plan on, but only from the state we think it is in. Null means something else got there first.
function movePlan(plan: Pick<ActionPlanDoc, "_id" | "workspaceId">, from: PlanStatus, changes: Partial<ActionPlanDoc>) {
  return ActionPlan.findOneAndUpdate({ _id: plan._id, workspaceId: plan.workspaceId, status: from }, { $set: changes }, { new: true }).lean<ActionPlanDoc>();
}

function audit(plan: ActionPlanDoc, type: Parameters<typeof recordAuditEvent>[0]["type"], actor: Actor, summary: string) {
  return recordAuditEvent({ workspaceId: plan.workspaceId as Types.ObjectId, type, actor, onBehalfOf: plan.onBehalfOf, summary });
}

// ---------- asking ----------

export async function requestPlan(agent: AgentIdentity, input: PlanRequestInput): Promise<PlanWithSteps> {
  const workspaceId = agent.workspaceId as Types.ObjectId;
  const key = { workspaceId, agentId: agent._id, idempotencyKey: input.idempotencyKey };
  const existing = await ActionPlan.findOne(key).lean<ActionPlanDoc>();
  if (existing) return samePlan(existing, input);

  await stopIfTooBusy(agent);
  await assertAgentMayAct(agent, input.onBehalfOf);
  assertLastStepOnly(input.steps);

  // Checked one after another: each step holds its daily-limit room before the next one is checked, so five small
  // refunds in one plan are measured together.
  const checked: Awaited<ReturnType<typeof checkRequest>>[] = [];
  const held: LimitReservation[] = [];
  try {
    for (const [index, step] of input.steps.entries()) {
      try {
        const result = await checkRequest(agent, { ...step, onBehalfOf: input.onBehalfOf });
        held.push(...result.reservations);
        checked.push(result);
      } catch (err) {
        if (err instanceof AppError) throw new AppError(err.statusCode, `Step ${index + 1}: ${err.message}`, err.details);
        throw err;
      }
    }
  } catch (err) {
    await releaseUnusedReservations(workspaceId, held);
    throw err;
  }

  const decision = checked.reduce<Decision>((strictest, { evaluation }) => (STRICTNESS[evaluation.decision] > STRICTNESS[strictest] ? evaluation.decision : strictest), "allow");
  const decisionReasons = checked.flatMap(({ evaluation }, index) => (evaluation.decision === decision ? evaluation.reasons.map((reason) => `Step ${index + 1}: ${reason}`) : []));
  const refused = decision === "deny";
  const waits = decision === "require_approval";
  if (refused) await releaseUnusedReservations(workspaceId, held);

  let plan: ActionPlanDoc;
  try {
    const created = await ActionPlan.create({
      ...key,
      agentName: agent.name,
      onBehalfOf: input.onBehalfOf,
      title: input.title,
      reason: input.reason || "",
      steps: input.steps.map(({ action, params }) => ({ action, params })),
      decision,
      decisionReasons,
      status: refused ? "denied" : waits ? "pending_approval" : "executing",
      decidedAt: waits ? undefined : new Date(),
      expiresAt: waits ? approvalDeadline(await getApprovalExpiryHours(workspaceId)) : undefined,
    });
    plan = created.toObject() as ActionPlanDoc;
  } catch (err) {
    if (!refused) await releaseUnusedReservations(workspaceId, held);
    const winner = isDuplicateKeyError(err) ? await ActionPlan.findOne(key).lean<ActionPlanDoc>() : null;
    if (winner) return samePlan(winner, input);
    throw err;
  }

  await ActionRecord.insertMany(
    checked.map(({ definition, params, prepared, evaluation, reservations }, index) => ({
      workspaceId,
      agentId: agent._id,
      agentName: agent.name,
      onBehalfOf: input.onBehalfOf,
      action: definition.key,
      params,
      facts: prepared.facts,
      summary: prepared.summary,
      reason: input.steps[index].reason || input.reason || "",
      decision: evaluation.decision,
      decisionReasons: evaluation.reasons,
      matchedPolicyIds: evaluation.matchedRuleIds,
      irreversible: definition.irreversible,
      // In a refused plan, the refused steps say so; the others were fine but never got their turn.
      status: refused ? (evaluation.decision === "deny" ? "denied" : "skipped") : "planned",
      limitReservations: refused ? [] : reservations,
      idempotencyKey: `plan:${plan._id}:${index + 1}`,
      plan: { id: plan._id, step: index + 1, of: checked.length, title: input.title },
    }))
  );

  await audit(plan, "plan_requested", agentActor(agent), `Asked for a plan of ${checked.length} steps: ${plan.title}`);
  if (refused) {
    await audit(plan, "plan_denied", SYSTEM_ACTOR, `Refused the plan "${plan.title}". ${decisionReasons.join(" ")}`);
    await stopAfterRefusals(agent);
    return withSteps(plan);
  }
  if (waits) {
    await audit(plan, "plan_waiting", SYSTEM_ACTOR, `The plan "${plan.title}" is waiting for approval. ${decisionReasons.join(" ")}`);
    const waiting = await withSteps(plan);
    notifyPlanWaiting(waiting.plan, waiting.steps);
    return waiting;
  }
  return runPlan(plan, SYSTEM_ACTOR);
}

// ---------- running, and putting back ----------

async function runPlan(plan: ActionPlanDoc, actor: Actor): Promise<PlanWithSteps> {
  const workspaceId = plan.workspaceId as Types.ObjectId;
  for (const step of await loadSteps(plan)) {
    // Shows the recovery job that this plan is still moving.
    await ActionPlan.updateOne({ _id: plan._id, workspaceId }, { $set: { updatedAt: new Date() } });
    let problem: string;
    try {
      const finished = await runPlanStep(step._id, workspaceId, actor);
      if (finished.status === "done") continue;
      problem = finished.errorMessage;
    } catch (err) {
      logger.error("a plan step could not run", { planId: String(plan._id), actionId: String(step._id), ...serializeError(err) });
      problem = safeErrorMessage(err);
    }
    return rollBack(plan, step.plan!.step, problem);
  }
  const done = await movePlan(plan, "executing", { status: "done", finishedAt: new Date() });
  if (!done) return getPlan(workspaceId, String(plan._id));
  await audit(done, "plan_done", actor, `Finished the plan "${plan.title}": all ${plan.steps.length} steps are done`);
  return withSteps(done);
}

// Undoes every finished step that can be undone, newest first. Returns what could not be put back.
async function putStepsBack(plan: ActionPlanDoc, actor: Actor) {
  const problems: string[] = [];
  for (const step of (await loadSteps(plan)).reverse()) {
    if (step.status !== "done" || !canBeUndone(step)) continue;
    try {
      await undoRecord(step, actor);
    } catch (err) {
      problems.push(`Step ${step.plan!.step} could not be put back: ${safeErrorMessage(err)}`);
    }
  }
  return problems;
}

/** A step failed (or the server stopped in the middle): put the finished steps back. Safe to run again. */
async function rollBack(plan: ActionPlanDoc, failedStep: number, problem: string, unsure = false): Promise<PlanWithSteps> {
  await closeWaitingSteps(plan, "skipped");
  const problems = await putStepsBack(plan, SYSTEM_ACTOR);
  const needsPerson = unsure || problems.length > 0;
  const errorMessage = [`Step ${failedStep} did not work: ${problem}`, ...problems].join(" ");
  const settled = await movePlan(plan, "executing", { status: needsPerson ? "needs_attention" : "rolled_back", failedStep, errorMessage, finishedAt: new Date() });
  if (!settled) return getPlan(plan.workspaceId as Types.ObjectId, String(plan._id));
  await audit(
    settled,
    needsPerson ? "plan_needs_attention" : "plan_rolled_back",
    SYSTEM_ACTOR,
    needsPerson ? `The plan "${plan.title}" stopped and needs a person to look at it. ${errorMessage}` : `Stopped the plan "${plan.title}" and put everything back. ${errorMessage}`
  );
  return withSteps(settled);
}

// ---------- deciding ----------

async function explainMissedDecision(plan: ActionPlanDoc) {
  const current = (await ActionPlan.findById(plan._id).lean<ActionPlanDoc>()) || plan;
  const expired = current.status === "expired" || (current.status === "pending_approval" && Boolean(await expirePlan(current)));
  return new ConflictError(expired ? EXPIRED_MESSAGE : "This plan was already approved or rejected.");
}

const STILL_WAITING = () => ({ status: "pending_approval" as const, expiresAt: { $gt: new Date() } });

async function findPlan(workspaceId: Types.ObjectId, planId: string) {
  const plan = Types.ObjectId.isValid(planId) ? await ActionPlan.findOne({ _id: planId, workspaceId }).lean<ActionPlanDoc>() : null;
  if (!plan) throw new NotFoundError("That plan was not found.");
  return plan;
}

export async function approvePlan(workspaceId: Types.ObjectId, planId: string, approver: Actor & { email: string }) {
  const waiting = await findPlan(workspaceId, planId);
  if (waiting.onBehalfOf.toLowerCase() === approver.email.toLowerCase()) {
    throw new ForbiddenError("You cannot approve a plan that was requested on your behalf. Ask another manager.");
  }
  await assertAgentNotPaused(workspaceId, waiting.agentId as Types.ObjectId);
  if ((await loadSteps(waiting)).length !== waiting.steps.length) throw new ConflictError("This plan is still being prepared. Please try again in a moment.");

  const plan = await ActionPlan.findOneAndUpdate(
    { _id: waiting._id, workspaceId, ...STILL_WAITING() },
    { $set: { status: "executing", approvedBy: approver.name, decidedAt: new Date() }, $unset: { expiresAt: 1 } },
    { new: true }
  ).lean<ActionPlanDoc>();
  if (!plan) throw await explainMissedDecision(waiting);
  await ActionRecord.updateMany({ workspaceId, "plan.id": plan._id }, { $set: { approvedBy: approver.name, decidedAt: new Date() } });
  await audit(plan, "plan_approved", approver, `Approved the plan "${plan.title}" (${plan.steps.length} steps)`);
  const result = await runPlan(plan, approver);
  notifyPlanDecided(result.plan, result.steps);
  return result;
}

export async function rejectPlan(workspaceId: Types.ObjectId, planId: string, approver: Actor, note = "") {
  const waiting = await findPlan(workspaceId, planId);
  const plan = await ActionPlan.findOneAndUpdate(
    { _id: waiting._id, workspaceId, ...STILL_WAITING() },
    { $set: { status: "rejected", rejectedBy: approver.name, decidedAt: new Date() }, $unset: { expiresAt: 1 } },
    { new: true }
  ).lean<ActionPlanDoc>();
  if (!plan) throw await explainMissedDecision(waiting);
  await closeWaitingSteps(plan, "rejected", { rejectedBy: approver.name, decidedAt: new Date() });
  await audit(plan, "plan_rejected", approver, `Rejected the plan "${plan.title}"${note ? `. Note: ${note}` : ""}`);
  const result = await withSteps(plan);
  notifyPlanDecided(result.plan, result.steps);
  return result;
}

/** Puts a finished plan back. What cannot be undone (a sent email) stays, and the steps say so. */
export async function undoPlan(workspaceId: Types.ObjectId, planId: string, user: Actor) {
  const current = await findPlan(workspaceId, planId);
  if (!planCanBeUndone(await withSteps(current))) throw new ConflictError("This plan has nothing that can be undone right now.");
  const plan = await movePlan(current, current.status, { status: "undoing" });
  if (!plan) throw new ConflictError("This plan is already being undone.");

  const problems = await putStepsBack(plan, user);
  const settled = await movePlan(
    plan,
    "undoing",
    problems.length ? { status: "needs_attention", errorMessage: problems.join(" ") } : { status: "undone", undoneBy: user.name, errorMessage: "" }
  );
  if (!settled) return getPlan(workspaceId, planId);
  await audit(
    settled,
    problems.length ? "plan_needs_attention" : "plan_undone",
    user,
    problems.length ? `Could not undo all of the plan "${plan.title}". ${problems.join(" ")}` : `Undid the plan "${plan.title}"`
  );
  return withSteps(settled);
}

// ---------- background jobs (see loaders/maintenance) ----------

async function expirePlan(plan: ActionPlanDoc) {
  const expired = await ActionPlan.findOneAndUpdate(
    { _id: plan._id, workspaceId: plan.workspaceId, status: "pending_approval", expiresAt: { $lte: new Date() } },
    { $set: { status: "expired" } },
    { new: true }
  ).lean<ActionPlanDoc>();
  if (!expired) return null;
  await closeWaitingSteps(expired, "expired");
  await audit(expired, "plan_expired", SYSTEM_ACTOR, `The plan "${expired.title}" expired. Nobody approved it in time.`);
  notifyPlanDecided(expired, await loadSteps(expired));
  return expired;
}

const BATCH = 100;

// Runs a job for each plan. One bad plan must not stop the rest. Ids only in the log.
async function forEachPlan(filter: FilterQuery<ActionPlanDoc>, job: (plan: ActionPlanDoc) => Promise<unknown>) {
  let count = 0;
  for (const plan of await ActionPlan.find(filter).limit(BATCH).lean<ActionPlanDoc[]>()) {
    try {
      if (await job(plan)) count += 1;
    } catch (err) {
      logger.error("a plan job failed", { planId: String(plan._id), workspaceId: String(plan.workspaceId), ...serializeError(err) });
    }
  }
  return count;
}

export function expireOverduePlans() {
  return forEachPlan({ status: "pending_approval", expiresAt: { $lte: new Date() } }, expirePlan);
}

/**
 * The server stopped while a plan was running or being undone. Runs after recoverInterruptedActions, which has already
 * settled the step that was in the middle: "failed" (we cannot know if it happened) or "done" again (an undo).
 */
export function recoverInterruptedPlans(now = new Date()) {
  const untouchedSince = { $lt: new Date(now.getTime() - INTERRUPTED_ACTION_TIMEOUT_MS) };
  return forEachPlan({ status: { $in: ["executing", "undoing"] }, updatedAt: untouchedSince }, async (plan) => {
    // Claimed by moving updatedAt, so two servers never put the same plan back at the same time.
    const claimed = await ActionPlan.updateOne({ _id: plan._id, status: plan.status, updatedAt: untouchedSince }, { $set: { updatedAt: new Date() } });
    if (!claimed.modifiedCount) return false;
    if (plan.status === "undoing") {
      return movePlan(plan, "undoing", { status: "needs_attention", errorMessage: "The undo was interrupted. Please try Undo once more." });
    }
    const steps = await loadSteps(plan);
    const failed = steps.find((step) => step.status === "failed");
    const next = failed || steps.find((step) => step.status === "planned") || steps[steps.length - 1];
    return rollBack(plan, next?.plan?.step || 1, failed?.errorMessage || "The server stopped before this step.", Boolean(failed));
  });
}

// ---------- reads ----------

export async function getPlan(workspaceId: Types.ObjectId, planId: string) {
  return withSteps(await findPlan(workspaceId, planId));
}

export async function listPlans(workspaceId: Types.ObjectId, filters: { status?: PlanStatus; limit?: number } = {}) {
  const plans = await ActionPlan.find({ workspaceId, ...(filters.status ? { status: filters.status } : {}) })
    .sort({ createdAt: -1, _id: -1 })
    .limit(Math.min(filters.limit || 50, 100))
    .lean<ActionPlanDoc[]>();
  return Promise.all(plans.map(withSteps));
}

function planCanBeUndone({ plan, steps }: PlanWithSteps) {
  return ["done", "needs_attention"].includes(plan.status) && steps.some((step) => step.status === "done" && canBeUndone(step));
}

// What people get back.
export function toPlanDto({ plan, steps }: PlanWithSteps) {
  return {
    id: String(plan._id),
    title: plan.title,
    reason: plan.reason,
    agentName: plan.agentName,
    onBehalfOf: plan.onBehalfOf,
    decision: plan.decision,
    decisionReasons: plan.decisionReasons,
    status: plan.status,
    errorMessage: plan.errorMessage,
    failedStep: plan.failedStep,
    approvedBy: plan.approvedBy,
    rejectedBy: plan.rejectedBy,
    undoneBy: plan.undoneBy,
    canUndo: planCanBeUndone({ plan, steps }),
    createdAt: plan.createdAt,
    expiresAt: plan.status === "pending_approval" ? plan.expiresAt : undefined,
    steps: steps.map(toActionDto),
  };
}

const AGENT_MESSAGES: Record<PlanStatus, string> = {
  pending_approval: "Waiting for a person to approve the whole plan. Nothing has run yet. Check again later with GET /api/agent/plans/:id.",
  denied: "Not allowed, so no step ran. Do not retry this plan; tell the person why.",
  rejected: "A person rejected this plan, so no step ran.",
  expired: "Nobody approved this plan in time, so no step ran. Ask again if it is still needed.",
  executing: "Running.",
  done: "Done: every step ran.",
  rolled_back: "A step failed, so the steps before it were put back. Nothing has changed.",
  needs_attention: "The plan stopped and could not be put back completely. A person has to look at it. Do not retry.",
  undoing: "Being undone.",
  undone: "This plan was undone by a person.",
};

// What both agent doors (REST and MCP) send back.
export async function describePlanForAgent({ plan, steps }: PlanWithSteps) {
  return {
    planId: String(plan._id),
    status: plan.status,
    decision: plan.decision,
    message: AGENT_MESSAGES[plan.status],
    reasons: plan.decisionReasons,
    ...(plan.errorMessage ? { problem: plan.errorMessage } : {}),
    ...(plan.status === "pending_approval" ? { expiresAt: plan.expiresAt } : {}),
    steps: await Promise.all(
      steps.map(async (step) => {
        const { actionId, status, result } = await describeForAgent(step);
        return { step: step.plan!.step, action: step.action, actionId, status, summary: step.summary, result };
      })
    ),
  };
}
