import { Schema, model, InferSchemaType, Types } from "mongoose";
import { ACTION_STATUSES, DECISIONS } from "../constants";

// Daily-limit room held for one action (see usageCounter.model). It is given back when the action
// is denied, rejected, fails, expires or is undone. `agentId` is null for company-wide limits.
const limitReservationSchema = new Schema(
  {
    ruleId: { type: Schema.Types.ObjectId, required: true },
    action: { type: String, required: true }, // the rule's action, e.g. "booking.cancel"
    agentId: { type: Schema.Types.ObjectId, default: null },
    field: { type: String, required: true }, // the rule's sumField, e.g. "facts.amount"
    day: { type: String, required: true }, // UTC day, e.g. "2026-10-28"
    amount: { type: Number, required: true },
  },
  { _id: false }
);

// The optional AgentReplay recording of a guided-demo journey (see services/replay/guidedJourney.service.ts).
// "sending": claimed, so only one recording is ever made; "sent": handed to the SDK with this run id;
// "confirmed": AgentReplay said the run arrived and links to this action.
export const REPLAY_RECORDING_STATES = ["sending", "sent", "confirmed"] as const;
const replayRecordingSchema = new Schema(
  {
    state: { type: String, enum: REPLAY_RECORDING_STATES, required: true },
    runId: { type: String, default: "" }, // the SDK's run id, the same id AgentReplay's ?externalId= filter finds
    sentAt: { type: Date, required: true },
    confirmedAt: { type: Date },
  },
  { _id: false }
);

// Set when this action is one step of a plan (see actionPlan.model). The title and the count are kept here too,
// so a list can show "Step 2 of 3" without reading the plan.
const planStepSchema = new Schema(
  {
    id: { type: Schema.Types.ObjectId, ref: "ActionPlan", required: true },
    step: { type: Number, required: true }, // 1, 2, 3...
    of: { type: Number, required: true },
    title: { type: String, required: true },
  },
  { _id: false }
);

// One document per action an agent asked for. It holds everything needed to
// explain the decision later and to undo the change.
const actionRecordSchema = new Schema(
  {
    workspaceId: { type: Schema.Types.ObjectId, ref: "Workspace", required: true },
    agentId: { type: Schema.Types.ObjectId, ref: "Agent", required: true },
    agentName: { type: String, required: true },
    onBehalfOf: { type: String, required: true }, // the human the agent is working for
    action: { type: String, required: true }, // e.g. "booking.cancel"
    params: { type: Schema.Types.Mixed, required: true }, // what the agent sent
    facts: { type: Schema.Types.Mixed, default: {} }, // what we looked up ourselves (trusted)
    summary: { type: String, required: true }, // plain-English sentence shown to people
    reason: { type: String, default: "" }, // the agent's own explanation
    decision: { type: String, enum: DECISIONS, required: true },
    decisionReasons: { type: [String], default: [] },
    matchedPolicyIds: { type: [Schema.Types.ObjectId], default: [] },
    irreversible: { type: Boolean, default: false },
    status: { type: String, enum: ACTION_STATUSES, required: true },
    beforeSnapshot: { type: Schema.Types.Mixed, default: null }, // state before the change, used by undo
    result: { type: Schema.Types.Mixed, default: null },
    errorMessage: { type: String, default: "" },
    approvedBy: { type: String, default: "" },
    rejectedBy: { type: String, default: "" },
    undoneBy: { type: String, default: "" },
    decidedAt: { type: Date },
    // A request nobody decides by this time becomes "expired". Only set while it waits for approval.
    expiresAt: { type: Date },
    limitReservations: { type: [limitReservationSchema], default: [] },
    executedAt: { type: Date },
    undoneAt: { type: Date },
    // Where the Slack approval message lives, so it can be updated once someone decides.
    slackChannelId: { type: String, default: "" },
    slackMessageTs: { type: String, default: "" },
    // "guided_booking" for the portfolio walkthrough's practice booking; empty for everything else.
    demoJourney: { type: String, default: "" },
    replayRecording: { type: replayRecordingSchema, default: undefined },
    plan: { type: planStepSchema, default: undefined },
    // Same key twice = same action. Unique per workspace + agent.
    idempotencyKey: { type: String, required: true },
  },
  { timestamps: true }
);

actionRecordSchema.index({ workspaceId: 1, agentId: 1, idempotencyKey: 1 }, { unique: true });
actionRecordSchema.index({ workspaceId: 1, status: 1, createdAt: -1 });
actionRecordSchema.index({ workspaceId: 1, action: 1, createdAt: -1 });
// The background jobs look for waiting requests that are overdue and for actions stuck mid-run.
actionRecordSchema.index({ status: 1, expiresAt: 1 });
actionRecordSchema.index({ status: 1, updatedAt: 1 });
actionRecordSchema.index({ "plan.id": 1, "plan.step": 1 }, { partialFilterExpression: { "plan.id": { $exists: true } } });
// The safety stop counts one agent's latest requests.
actionRecordSchema.index({ workspaceId: 1, agentId: 1, createdAt: -1 });

export type ActionRecordDoc = InferSchemaType<typeof actionRecordSchema> & {
  _id: Types.ObjectId;
  createdAt: Date;
  updatedAt: Date;
};
export const ActionRecord = model("ActionRecord", actionRecordSchema);
