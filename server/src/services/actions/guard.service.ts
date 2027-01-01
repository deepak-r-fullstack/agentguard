import { FilterQuery, Types } from "mongoose";
import { ActionRecord, ActionRecordDoc } from "../../models/actionRecord.model";
import { ActionPlan } from "../../models/actionPlan.model";
import { AgentDoc } from "../../models/agent.model";
import { ActionStatus } from "../../constants";
import { AppError, BadRequestError, ConflictError, ForbiddenError, NotFoundError } from "../../helpers/errors";
import { logger, serializeError } from "../../utils/logger";
import { Actor, canonicalJson, recordAuditEvent, SYSTEM_ACTOR } from "../audit/audit.service";
import { evaluatePolicies } from "../policy/policyEngine";
import { getEnabledRules } from "../policy/policy.service";
import { decideAndReserve, releaseLimitReservations, releaseUnusedReservations } from "../policy/dailyLimit.service";
import { assertAgentMayAct, assertAgentNotPaused } from "../agents/agentPause.service";
import { stopAfterRefusals, stopIfTooBusy } from "../agents/safetyStop.service";
import { approvalDeadline, EXPIRED_MESSAGE, expireAction, getApprovalExpiryHours } from "../approvals/approvalExpiry.service";
import { notifyApprovalRequested, notifyDecisionMade } from "../slack/slack.service";
import { DEFAULT_CURRENCY, formatMoney } from "../../utils/format";
import { ActionContext, ActionDefinition, getActionDefinition } from "./actionRegistry";
import { getWorkspaceCurrency, withMoneyFields } from "./money.service";
import { GUIDED_BOOKING_JOURNEY, recordGuidedJourney } from "../replay/guidedJourney.service";

// ---------------------------------------------------------------------------
// The guard: the one entry point an agent may use to change anything.
//   1. Same idempotency key again?  -> return the first result, do nothing new
//      Agent paused by an admin?    -> refuse, whatever the rules say
//   2. Validate params against the registered action
//   3. Look up trusted facts from the system of record
//   4. Deterministic policy check (no AI)
//   5. Record + audit, then execute now, wait for a person, or refuse
// The daily-limit check and the reservation of its room happen together in step 4, atomically.
// ---------------------------------------------------------------------------

export interface ActionRequestInput {
  action: string;
  params: unknown;
  reason?: string;
  onBehalfOf: string;
  idempotencyKey: string;
  // Set only by the guided walkthrough (never by the agent APIs), so its journey can be recorded once it is decided.
  demoJourney?: typeof GUIDED_BOOKING_JOURNEY;
}

export type AgentIdentity = Pick<AgentDoc, "_id" | "workspaceId" | "name">;

export function agentActor(agent: AgentIdentity): Actor {
  return { type: "agent", id: String(agent._id), name: agent.name };
}

export function isDuplicateKeyError(err: unknown): boolean {
  return typeof err === "object" && err !== null && (err as { code?: number }).code === 11000;
}

// People see this message, so only pass on our own (safe, written-by-us) messages.
export function safeErrorMessage(err: unknown): string {
  return err instanceof AppError ? err.message : "The action failed because of an unexpected error.";
}

// Both the early lookup and a concurrent insert's losing request must agree on
// what the key means. A reused key cannot silently return another request's result.
function sameRequest(record: ActionRecordDoc, input: ActionRequestInput): ActionRecordDoc {
  if (record.action !== input.action || canonicalJson(record.params) !== canonicalJson(input.params) || record.onBehalfOf !== input.onBehalfOf) {
    throw new ConflictError("This idempotency key was already used for a different action, details or person.");
  }
  return record;
}

/**
 * Steps 2 to 4 for one action: is it registered, what are the trusted facts, and what do the rules say? It records
 * nothing and runs nothing, but it does hold daily-limit room: whoever calls it must save or release `reservations`.
 */
export async function checkRequest(agent: AgentIdentity, input: Pick<ActionRequestInput, "action" | "params" | "onBehalfOf">) {
  const workspaceId = agent.workspaceId as Types.ObjectId;
  const currency = await getWorkspaceCurrency(workspaceId);
  const ctx: ActionContext = { workspaceId, currency };

  // 2. Only registered actions with valid params.
  let definition;
  try {
    definition = getActionDefinition(input.action);
  } catch (err) {
    await recordAuditEvent({
      workspaceId,
      type: "action_denied",
      actor: agentActor(agent),
      onBehalfOf: input.onBehalfOf,
      summary: `Blocked an attempt to use an unregistered action ("${String(input.action).slice(0, 60)}")`,
    });
    await stopAfterRefusals(agent);
    throw err;
  }

  const parsedParams = definition.paramsSchema.safeParse(input.params);
  if (!parsedParams.success) {
    throw new BadRequestError("The action's details are not valid.", parsedParams.error.flatten());
  }
  const params = parsedParams.data;

  // 3. Facts come from our own lookup, never from the agent's claims.
  const prepared = await definition.prepare(params, ctx);

  // 4. Deterministic policy check. Daily-limit room is reserved in the same step, so two requests
  // arriving together cannot both take the last of it.
  const rules = await getEnabledRules(workspaceId);
  const context = { params, facts: prepared.facts, agentName: agent.name, onBehalfOf: input.onBehalfOf };
  const { evaluation, reservations } = await decideAndReserve({
    workspaceId,
    agentId: agent._id as Types.ObjectId,
    action: definition.key,
    rules,
    context,
    evaluate: (usageByRuleId) =>
      evaluatePolicies(rules, {
        action: definition.key,
        irreversible: definition.irreversible,
        requiresApproval: definition.requiresApproval,
        usageByRuleId,
        money: { currency, fields: definition.moneyFields.facts.map((field) => `facts.${field}`) },
        context,
      }),
  });
  return { definition, params, prepared, evaluation, reservations };
}

export async function requestAction(agent: AgentIdentity, input: ActionRequestInput): Promise<ActionRecordDoc> {
  const workspaceId = agent.workspaceId as Types.ObjectId;

  // 1. Idempotency: a retried request (network blip, agent loop) must not act twice.
  const existing = await ActionRecord.findOne({
    workspaceId,
    agentId: agent._id,
    idempotencyKey: input.idempotencyKey,
  }).lean<ActionRecordDoc>();
  if (existing) return sameRequest(existing, input);

  // The safety stop: too many requests in a short time look like a runaway loop, so the agent is paused here.
  await stopIfTooBusy(agent);
  // The emergency stop: a paused agent cannot start anything new, whichever door it came through.
  await assertAgentMayAct(agent, input.onBehalfOf);

  const { definition, params, prepared, evaluation, reservations } = await checkRequest(agent, input);

  const initialStatus: ActionStatus =
    evaluation.decision === "allow" ? "executing" : evaluation.decision === "deny" ? "denied" : "pending_approval";

  // 5. Record it. A unique index on the idempotency key settles races between identical retries.
  let record;
  try {
    const expiresAt =
      evaluation.decision === "require_approval" ? approvalDeadline(await getApprovalExpiryHours(workspaceId)) : undefined;
    record = await ActionRecord.create({
      workspaceId,
      agentId: agent._id,
      agentName: agent.name,
      onBehalfOf: input.onBehalfOf,
      action: definition.key,
      params,
      facts: prepared.facts,
      summary: prepared.summary,
      reason: input.reason || "",
      decision: evaluation.decision,
      decisionReasons: evaluation.reasons,
      matchedPolicyIds: evaluation.matchedRuleIds,
      irreversible: definition.irreversible,
      status: initialStatus,
      idempotencyKey: input.idempotencyKey,
      demoJourney: input.demoJourney || "",
      decidedAt: evaluation.decision === "require_approval" ? undefined : new Date(),
      expiresAt,
      limitReservations: reservations,
    });
  } catch (err) {
    // No action was created, so the room held for it goes back.
    await releaseUnusedReservations(workspaceId, reservations);
    if (isDuplicateKeyError(err)) {
      const winner = await ActionRecord.findOne({
        workspaceId,
        agentId: agent._id,
        idempotencyKey: input.idempotencyKey,
      }).lean<ActionRecordDoc>();
      if (winner) return sameRequest(winner, input);
    }
    throw err;
  }

  await recordAuditEvent({
    workspaceId,
    type: "action_requested",
    actionId: record._id,
    actor: agentActor(agent),
    onBehalfOf: input.onBehalfOf,
    summary: `Asked to: ${prepared.summary}`,
  });

  if (evaluation.decision === "deny") {
    await recordAuditEvent({
      workspaceId,
      type: "action_denied",
      actionId: record._id,
      actor: SYSTEM_ACTOR,
      onBehalfOf: input.onBehalfOf,
      summary: `Refused: ${evaluation.reasons.join(" ")}`,
    });
    await stopAfterRefusals(agent);
    return record.toObject() as ActionRecordDoc;
  }

  if (evaluation.decision === "require_approval") {
    await recordAuditEvent({
      workspaceId,
      type: "approval_requested",
      actionId: record._id,
      actor: SYSTEM_ACTOR,
      onBehalfOf: input.onBehalfOf,
      summary: `Waiting for approval: ${evaluation.reasons.join(" ")}`,
    });
    const waiting = record.toObject() as ActionRecordDoc;
    // Fire-and-forget: the agent gets its answer without waiting for Slack, and a Slack failure never fails the request.
    notifyApprovalRequested(waiting);
    return waiting;
  }

  return executeAction(record._id, workspaceId, SYSTEM_ACTOR);
}

// Moves an executing action to its final state. Returns null when something else got there first
// (the recovery job, after an interruption), so a late finish never overwrites what it decided.
function settleExecution(record: Pick<ActionRecordDoc, "_id" | "workspaceId">, changes: Record<string, unknown>) {
  return ActionRecord.findOneAndUpdate(
    { _id: record._id, workspaceId: record.workspaceId, status: "executing" },
    { $set: changes },
    { new: true }
  ).lean<ActionRecordDoc>();
}

// Time can pass between the decision and the run: a person approves later, or an earlier step of the same plan changes
// the booking. The approval was for the amount they saw, so a different amount stops the action instead of running.
async function assertAmountsUnchanged(definition: ActionDefinition, record: ActionRecordDoc) {
  const fields = definition.moneyFields.facts;
  if (fields.length === 0 || (!record.approvedBy && !record.plan)) return;
  const { workspaceId, facts } = record;
  const currency = await getWorkspaceCurrency(workspaceId as Types.ObjectId);
  const now = (await definition.prepare(record.params, { workspaceId: workspaceId as Types.ObjectId, currency })).facts;
  const changed = fields.find((field) => typeof facts?.[field] === "number" && facts[field] !== now[field]);
  if (!changed) return;
  const [before, after] = [facts[changed], now[changed]].map((amount) => formatMoney(Number(amount), currency));
  throw new ConflictError(`The amount changed after this was decided: it was ${before} and is now ${after}. Nothing was done.`);
}

/** Runs one step of a plan that has been decided. Like any action, it ends as "done" or "failed" and never throws for a failed action. */
export async function runPlanStep(actionId: Types.ObjectId, workspaceId: Types.ObjectId, actor: Actor) {
  const claimed = await ActionRecord.updateOne({ _id: actionId, workspaceId, status: "planned" }, { $set: { status: "executing" } });
  if (!claimed.modifiedCount) throw new ConflictError("This step is not ready to run.");
  return executeAction(actionId, workspaceId, actor);
}

/**
 * Runs an action that is already in the "executing" state. Saves the
 * before-snapshot first, so undo always has what it needs.
 */
async function executeAction(actionId: Types.ObjectId, workspaceId: Types.ObjectId, actor: Actor) {
  const record = await ActionRecord.findOne({ _id: actionId, workspaceId, status: "executing" }).lean<ActionRecordDoc>();
  if (!record) throw new ConflictError("This action is not ready to run.");

  const definition = getActionDefinition(record.action);
  const ctx: ActionContext = { workspaceId, approvedFacts: record.facts };
  const latest = () => ActionRecord.findOne({ _id: actionId, workspaceId }).lean<ActionRecordDoc>() as Promise<ActionRecordDoc>;

  try {
    await assertAmountsUnchanged(definition, record);
    if (definition.snapshot) {
      const beforeSnapshot = await definition.snapshot(record.params, ctx);
      const saved = await ActionRecord.updateOne({ _id: record._id, workspaceId, status: "executing" }, { $set: { beforeSnapshot } });
      if (!saved.matchedCount) return latest();
      ctx.beforeSnapshot = beforeSnapshot;
    }
    const result = await definition.run(record.params, ctx);
    const done = await settleExecution(record, { status: "done", result, executedAt: new Date() });
    if (!done) return latest();
    await recordAuditEvent({
      workspaceId,
      type: "action_executed",
      actionId: record._id,
      actor,
      onBehalfOf: record.onBehalfOf,
      summary: `Done: ${record.summary}`,
    });
    return done;
  } catch (err) {
    logger.warn("action execution failed", { actionId: String(record._id), action: record.action, ...serializeError(err) });
    const errorMessage = safeErrorMessage(err);
    const failed = await settleExecution(record, { status: "failed", errorMessage });
    if (!failed) return latest();
    await releaseLimitReservations(failed); // a failed action no longer counts towards a daily limit
    await recordAuditEvent({
      workspaceId,
      type: "action_failed",
      actionId: record._id,
      actor,
      onBehalfOf: record.onBehalfOf,
      summary: `Failed: ${record.summary}. ${errorMessage}`,
    });
    return failed;
  }
}

const PART_OF_PLAN_MESSAGE = "This is one step of a plan. Steps are decided and undone together, so open the plan instead.";

// A decision that missed: say why. A request that is overdue but not yet swept is expired right here,
// so nobody can approve it in the gap between its deadline and the next sweep.
async function explainMissedDecision(workspaceId: Types.ObjectId, actionId: string) {
  const current = await ActionRecord.findOne({ _id: actionId, workspaceId }).select("_id workspaceId status plan").lean();
  if (!current) return new NotFoundError("That action was not found.");
  if (current.plan) return new ConflictError(PART_OF_PLAN_MESSAGE);
  const expired = current.status === "expired" || (current.status === "pending_approval" && Boolean(await expireAction(current)));
  return new ConflictError(expired ? EXPIRED_MESSAGE : "This action was already approved or rejected.");
}

// A request can be decided only while it waits and its deadline has not passed (requests from before expiry existed have none).
const STILL_WAITING = (now: Date) => ({ status: "pending_approval", $or: [{ expiresAt: { $gt: now } }, { expiresAt: null }] });

export async function approveAction(workspaceId: Types.ObjectId, actionId: string, approver: Actor & { email: string }) {
  const pending = await ActionRecord.findOne({ _id: actionId, workspaceId }).lean<ActionRecordDoc>();
  if (!pending) throw new NotFoundError("That action was not found.");
  // Separation of duties: nobody approves work requested on their own behalf.
  if (pending.onBehalfOf.toLowerCase() === approver.email.toLowerCase()) {
    throw new ForbiddenError("You cannot approve an action that was requested on your behalf. Ask another manager.");
  }

  // While an agent is paused, nothing it asked for runs. The request keeps waiting and can still be rejected.
  await assertAgentNotPaused(workspaceId, pending.agentId as Types.ObjectId);

  // Atomic state change: if two managers click Approve together, only one wins.
  const record = await ActionRecord.findOneAndUpdate(
    { _id: actionId, workspaceId, ...STILL_WAITING(new Date()) },
    { $set: { status: "executing", approvedBy: approver.name, decidedAt: new Date() }, $unset: { expiresAt: 1 } },
    { new: true }
  );
  if (!record) throw await explainMissedDecision(workspaceId, actionId);

  await recordAuditEvent({
    workspaceId,
    type: "action_approved",
    actionId: record._id,
    actor: approver,
    onBehalfOf: record.onBehalfOf,
    summary: `Approved: ${record.summary}`,
  });
  const executed = await executeAction(record._id, workspaceId, approver);
  notifyDecisionMade(executed); // keeps the Slack message in step when the web app made the decision
  recordGuidedJourney(executed); // optional AgentReplay recording of the guided demo; never waits, never fails the approval
  return executed;
}

export async function rejectAction(workspaceId: Types.ObjectId, actionId: string, approver: Actor, note = "") {
  const record = await ActionRecord.findOneAndUpdate(
    { _id: actionId, workspaceId, ...STILL_WAITING(new Date()) },
    { $set: { status: "rejected", rejectedBy: approver.name, decidedAt: new Date() }, $unset: { expiresAt: 1 } },
    { new: true }
  );
  if (!record) throw await explainMissedDecision(workspaceId, actionId);
  await releaseLimitReservations(record); // a rejected request no longer counts towards a daily limit
  await recordAuditEvent({
    workspaceId,
    type: "action_rejected",
    actionId: record._id,
    actor: approver,
    onBehalfOf: record.onBehalfOf,
    summary: `Rejected: ${record.summary}${note ? ` — note: ${note}` : ""}`,
  });
  const rejected = record.toObject() as ActionRecordDoc;
  notifyDecisionMade(rejected);
  recordGuidedJourney(rejected);
  return rejected;
}

export async function undoAction(workspaceId: Types.ObjectId, actionId: string, user: Actor) {
  const current = await ActionRecord.findOne({ _id: actionId, workspaceId }).lean<ActionRecordDoc>();
  if (!current) throw new NotFoundError("That action was not found.");
  if (current.plan) throw new ConflictError(PART_OF_PLAN_MESSAGE);
  return undoRecord(current, user);
}

/** The undo itself. People come in through undoAction; a plan puts its own steps back through here (see plan.service). */
export async function undoRecord(current: ActionRecordDoc, user: Actor) {
  const workspaceId = current.workspaceId as Types.ObjectId;
  const definition = getActionDefinition(current.action);
  if (!definition.undo) throw new ConflictError("This action is permanent and cannot be undone.");

  // Only one request can move "done" -> "undoing"; a double-click finds nothing to update.
  const record = await ActionRecord.findOneAndUpdate(
    { _id: current._id, workspaceId, status: "done" },
    { $set: { status: "undoing" } },
    { new: true }
  );
  if (!record) throw new ConflictError("This action cannot be undone right now (it may already be undone).");

  try {
    await definition.undo(record.beforeSnapshot, { workspaceId, completedResult: record.result });
    const undone = await ActionRecord.findOneAndUpdate(
      { _id: record._id, workspaceId, status: "undoing" },
      { $set: { status: "undone", undoneBy: user.name, undoneAt: new Date() } },
      { new: true }
    ).lean<ActionRecordDoc>();
    // Only the recovery job moves an undo out of "undoing" (after a long interruption); it has then put the action back to "done".
    if (!undone) throw new ConflictError("This undo took too long and was marked as interrupted. Please check the booking.");
    await releaseLimitReservations(undone); // an undone action no longer counts towards a daily limit
    await recordAuditEvent({
      workspaceId,
      type: "action_undone",
      actionId: record._id,
      actor: user,
      onBehalfOf: record.onBehalfOf,
      summary: `Undid: ${record.summary}`,
    });
    return undone;
  } catch (err) {
    // Put it back to "done" so a person can look and try again.
    await ActionRecord.updateOne({ _id: record._id, workspaceId, status: "undoing" }, { $set: { status: "done" } });
    await recordAuditEvent({
      workspaceId,
      type: "undo_failed",
      actionId: record._id,
      actor: user,
      onBehalfOf: record.onBehalfOf,
      summary: `Could not undo: ${record.summary}. ${safeErrorMessage(err)}`,
    });
    throw err instanceof AppError ? err : new ConflictError(safeErrorMessage(err));
  }
}

// ---------- reads ----------

export interface ActionListFilters {
  status?: ActionStatus;
  action?: string;
  limit?: number;
}

export async function listActions(workspaceId: Types.ObjectId, filters: ActionListFilters = {}) {
  const query: FilterQuery<ActionRecordDoc> = { workspaceId };
  if (filters.status) query.status = filters.status;
  if (filters.action) query.action = filters.action;
  return ActionRecord.find(query)
    .sort({ createdAt: -1, _id: -1 })
    .limit(Math.min(filters.limit || 100, 500))
    .lean<ActionRecordDoc[]>();
}

export async function getAction(workspaceId: Types.ObjectId, actionId: string) {
  const record = await ActionRecord.findOne({ _id: actionId, workspaceId }).lean<ActionRecordDoc>();
  if (!record) throw new NotFoundError("That action was not found.");
  return record;
}

// What is waiting for a person: single actions and whole plans.
export async function countPendingApprovals(workspaceId: Types.ObjectId) {
  const waiting = { workspaceId, status: "pending_approval" as const };
  const [actions, plans] = await Promise.all([ActionRecord.countDocuments(waiting), ActionPlan.countDocuments(waiting)]);
  return actions + plans;
}

// What people and agents get back. The before-snapshot stays server-side.
export function toActionDto(record: ActionRecordDoc) {
  const definition = (() => {
    try {
      return getActionDefinition(record.action);
    } catch {
      return null;
    }
  })();
  return {
    id: String(record._id),
    action: record.action,
    actionLabel: definition?.label || record.action,
    agentName: record.agentName,
    onBehalfOf: record.onBehalfOf,
    summary: record.summary,
    reason: record.reason,
    params: record.params,
    facts: record.facts,
    decision: record.decision,
    decisionReasons: record.decisionReasons,
    irreversible: record.irreversible,
    status: record.status,
    canUndo: record.status === "done" && Boolean(definition?.undo) && !record.plan, // a plan is undone as a whole
    plan: record.plan ? { id: String(record.plan.id), step: record.plan.step, of: record.plan.of, title: record.plan.title } : undefined,
    guidedDemo: record.demoJourney === GUIDED_BOOKING_JOURNEY,
    result: record.result,
    errorMessage: record.errorMessage,
    approvedBy: record.approvedBy,
    rejectedBy: record.rejectedBy,
    undoneBy: record.undoneBy,
    createdAt: record.createdAt,
    expiresAt: record.status === "pending_approval" ? record.expiresAt : undefined,
    decidedAt: record.decidedAt,
    executedAt: record.executedAt,
    undoneAt: record.undoneAt,
  };
}

// Short reply for agents: what happened and what to do next.
// Every amount comes with its currency and a formatted string (see money.service), so an
// agent never has to guess whether "3900" means rupees, dollars or cents. These are added
// next to the existing fields; nothing was renamed or removed.
export function toAgentResponse(record: ActionRecordDoc, currency = DEFAULT_CURRENCY) {
  const messages: Record<string, string> = {
    done: "Done.",
    pending_approval: "Waiting for a person to approve. Check again later with GET /api/agent/actions/:id.",
    denied: "Not allowed. Do not retry this action; tell the person why.",
    rejected: "A person rejected this action.",
    expired: "Nobody approved this request in time, so it expired and nothing was done. Ask again if it is still needed.",
    failed: `The action failed: ${record.errorMessage}`,
    undone: "This action was undone by a person.",
    executing: "Running.",
    undoing: "Being undone.",
    planned: "Part of a plan that has not run yet.",
    skipped: "Not run, because the plan it belongs to stopped first.",
  };
  const moneyFields = (() => {
    try {
      return getActionDefinition(record.action).moneyFields;
    } catch {
      return { facts: [], result: [] };
    }
  })();
  return {
    actionId: String(record._id),
    status: record.status,
    decision: record.decision,
    message: messages[record.status] || record.status,
    reasons: record.decisionReasons,
    // Only while a person still has to decide: when to give up waiting.
    ...(record.status === "pending_approval" && record.expiresAt ? { expiresAt: record.expiresAt } : {}),
    result: record.status === "done" ? withMoneyFields(record.result, moneyFields.result, currency) : null,
    facts: withMoneyFields(record.facts, moneyFields.facts, currency),
    currency,
  };
}

// What both agent doors (REST and MCP) send back: the reply above, in the workspace's own currency.
export async function describeForAgent(record: ActionRecordDoc) {
  return toAgentResponse(record, await getWorkspaceCurrency(record.workspaceId as Types.ObjectId));
}
