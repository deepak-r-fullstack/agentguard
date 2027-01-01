import { Types } from "mongoose";
import { MAX_AGENTS } from "../../constants";
import { ConflictError } from "../../helpers/errors";
import { Agent, AgentDoc } from "../../models/agent.model";
import { Actor, recordAuditEvent } from "../audit/audit.service";
import { generateApiKey } from "../auth/auth.service";

function isDuplicateKeyError(err: unknown): boolean {
  return typeof err === "object" && err !== null && (err as { code?: number }).code === 11000;
}

/** Adds an agent with its first key. The key is returned once; only its hash is stored. The company's rules apply to it at once. */
export async function addAgent(workspaceId: Types.ObjectId, input: { name: string; description: string }, actor: Actor) {
  if ((await Agent.countDocuments({ workspaceId })) >= MAX_AGENTS) {
    throw new ConflictError(`A company can have up to ${MAX_AGENTS} agents. Create a new key for one you no longer use instead.`);
  }
  const { apiKey, apiKeyHash, apiKeyPreview } = generateApiKey();
  let agent: AgentDoc;
  try {
    agent = (await Agent.create({ ...input, workspaceId, apiKeyHash, apiKeyPreview })).toObject() as AgentDoc;
  } catch (err) {
    // The unique index decides, so a double click adds one agent, not two.
    if (isDuplicateKeyError(err)) throw new ConflictError("You already have an agent with that name. Please use a different one.");
    throw err;
  }
  await recordAuditEvent({ workspaceId, type: "agent_added", actor, summary: `Added the agent ${agent.name}` });
  return { agent, apiKey };
}
