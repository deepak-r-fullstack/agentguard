import { Schema, model, InferSchemaType, Types } from "mongoose";
import { DECISIONS, PLAN_STATUSES } from "../constants";

// Several actions an agent wants to do together: one decision, run in order, put back together.
// Each step is an ordinary ActionRecord that points here with `plan.id`, so its facts, its undo data and its history
// work exactly like any other action's. This document only holds what belongs to the whole.
const actionPlanSchema = new Schema(
  {
    workspaceId: { type: Schema.Types.ObjectId, ref: "Workspace", required: true },
    agentId: { type: Schema.Types.ObjectId, ref: "Agent", required: true },
    agentName: { type: String, required: true },
    onBehalfOf: { type: String, required: true },
    title: { type: String, required: true }, // the agent's own short name for the plan
    reason: { type: String, default: "" },
    steps: { type: [{ _id: false, action: String, params: Schema.Types.Mixed }], required: true }, // exactly what was asked, to recognise a retry
    decision: { type: String, enum: DECISIONS, required: true }, // the strictest decision among the steps
    decisionReasons: { type: [String], default: [] },
    status: { type: String, enum: PLAN_STATUSES, required: true },
    errorMessage: { type: String, default: "" }, // what went wrong, in plain words
    failedStep: { type: Number },
    approvedBy: { type: String, default: "" },
    rejectedBy: { type: String, default: "" },
    undoneBy: { type: String, default: "" },
    decidedAt: { type: Date },
    expiresAt: { type: Date },
    finishedAt: { type: Date },
    slackChannelId: { type: String, default: "" },
    slackMessageTs: { type: String, default: "" },
    idempotencyKey: { type: String, required: true },
  },
  { timestamps: true, minimize: false }
);

actionPlanSchema.index({ workspaceId: 1, agentId: 1, idempotencyKey: 1 }, { unique: true });
actionPlanSchema.index({ workspaceId: 1, status: 1, createdAt: -1 });
actionPlanSchema.index({ status: 1, expiresAt: 1 });
actionPlanSchema.index({ status: 1, updatedAt: 1 });

export type ActionPlanDoc = InferSchemaType<typeof actionPlanSchema> & {
  _id: Types.ObjectId;
  createdAt: Date;
  updatedAt: Date;
};
export const ActionPlan = model("ActionPlan", actionPlanSchema);
