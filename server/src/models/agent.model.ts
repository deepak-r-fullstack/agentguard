import { Schema, model, InferSchemaType, Types } from "mongoose";

// An AI agent that is allowed to call AgentGuard. Agents authenticate with an
// API key; only its SHA-256 hash is stored, so a database leak does not leak keys.
const agentSchema = new Schema(
  {
    workspaceId: { type: Schema.Types.ObjectId, ref: "Workspace", required: true, index: true },
    name: { type: String, required: true, trim: true },
    description: { type: String, default: "" },
    apiKeyHash: { type: String, required: true, unique: true, select: false },
    apiKeyPreview: { type: String, required: true }, // e.g. "agk_3f9c…" so people can tell keys apart
    // false = paused: the key still works for reading, but every new action is refused (see agentPause.service).
    active: { type: Boolean, default: true },
    pausedBy: { type: String, default: "" },
    pausedAt: { type: Date },
    pausedReason: { type: String, default: "" }, // why the safety stop paused it; empty when a person did
    resumedAt: { type: Date }, // the safety stop only counts what happened after this
    blockedWhilePaused: { type: Number, default: 0 }, // how many times it tried to act since it was paused
  },
  { timestamps: true }
);

// People tell agents apart by name, and rules can use it, so a company has each name once ("Chat Bot" = "chat bot").
agentSchema.index({ workspaceId: 1, name: 1 }, { unique: true, collation: { locale: "en", strength: 2 } });

export type AgentDoc = InferSchemaType<typeof agentSchema> & { _id: Types.ObjectId };
export const Agent = model("Agent", agentSchema);
