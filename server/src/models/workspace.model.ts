import { Schema, model, InferSchemaType } from "mongoose";
import { DEFAULT_APPROVAL_EXPIRY_HOURS, DEFAULT_SAFETY_STOP_REFUSALS, DEFAULT_SAFETY_STOP_REQUESTS } from "../constants";

// A workspace is one customer company. Every other document carries its
// workspaceId, and every query filters by it, so companies never see each other's data.
const workspaceSchema = new Schema(
  {
    name: { type: String, required: true, trim: true },
    slug: { type: String, required: true, unique: true, lowercase: true, trim: true },
    currency: { type: String, default: "INR" },
    // Slack channel (e.g. "C0123456789") that gets approval requests. Empty = Slack is not used.
    slackChannelId: { type: String, default: "", trim: true },
    // How long a request may wait for a person before it expires. Admins change it on the Rules screen.
    approvalExpiryHours: { type: Number, default: DEFAULT_APPROVAL_EXPIRY_HOURS },
    // Pauses an agent by itself when it behaves strangely (see safetyStop.service). Off until an admin turns it on.
    safetyStop: {
      enabled: { type: Boolean, default: false },
      maxRefusals: { type: Number, default: DEFAULT_SAFETY_STOP_REFUSALS },
      maxRequests: { type: Number, default: DEFAULT_SAFETY_STOP_REQUESTS },
    },
    // Only for a demo visitor's own practice company: the slug of the demo company it was copied from, and when it is deleted.
    demoOf: { type: String },
    demoExpiresAt: { type: Date },
  },
  { timestamps: true }
);
workspaceSchema.index({ demoExpiresAt: 1 }, { sparse: true });

export type WorkspaceDoc = InferSchemaType<typeof workspaceSchema>;
export const Workspace = model("Workspace", workspaceSchema);
