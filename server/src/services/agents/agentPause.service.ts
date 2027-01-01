import { Types } from "mongoose";
import { Agent, AgentDoc } from "../../models/agent.model";
import { ConflictError, ForbiddenError, NotFoundError } from "../../helpers/errors";
import { Actor, recordAuditEvent, SYSTEM_ACTOR } from "../audit/audit.service";

// ---------------------------------------------------------------------------
// Pause agent: the emergency stop. While an agent is paused:
//   - every new action it asks for is refused, over REST, MCP and the playground alike
//   - its waiting requests cannot be approved (they can still be rejected)
//   - it can still read the status of what it asked for before
// An action that was already running when someone pressed Pause is allowed to finish.
// The guard reads the agent's current state on every request, so a pause works on the very next one.
// ---------------------------------------------------------------------------

/** Called by the guard before anything else happens. Counts the attempt, so people can see a runaway agent is still trying. */
export async function assertAgentMayAct(agent: Pick<AgentDoc, "_id" | "workspaceId" | "name">, onBehalfOf: string) {
  const paused = await Agent.findOneAndUpdate(
    { _id: agent._id, workspaceId: agent.workspaceId, active: false },
    { $inc: { blockedWhilePaused: 1 } },
    { new: true, timestamps: false }
  ).lean<AgentDoc>();
  if (!paused) return;

  // One audit entry per pause, not one per attempt: an agent stuck in a loop must not flood the audit log.
  if (paused.blockedWhilePaused === 1) {
    await recordAuditEvent({
      workspaceId: agent.workspaceId as Types.ObjectId,
      type: "agent_blocked",
      actor: SYSTEM_ACTOR,
      onBehalfOf,
      summary: `Refused a request from ${paused.name}, because the agent is paused. Further attempts are counted on the Agents screen.`,
    });
  }
  const pausedBy = paused.pausedReason ? "was paused by the safety stop" : "is paused by an admin";
  throw new ForbiddenError(`${paused.name} ${pausedBy}, so nothing was done. Do not retry; tell the person you are working for.`);
}

/** Called before an approval. Nothing a paused agent asked for may run. */
export async function assertAgentNotPaused(workspaceId: Types.ObjectId, agentId: Types.ObjectId) {
  const paused = await Agent.findOne({ _id: agentId, workspaceId, active: false }).select("name").lean();
  if (paused) throw new ConflictError(`${paused.name} is paused, so its requests cannot be approved. An admin can resume it on the Agents screen.`);
}

async function findAgent(workspaceId: Types.ObjectId, agentId: string) {
  const agent = Types.ObjectId.isValid(agentId) ? await Agent.findOne({ _id: agentId, workspaceId }).lean<AgentDoc>() : null;
  if (!agent) throw new NotFoundError("That agent was not found.");
  return agent;
}

// `reason` is set only by the safety stop (see safetyStop.service), which presses this same button.
export async function pauseAgent(workspaceId: Types.ObjectId, agentId: string, actor: Actor, reason = "") {
  const agent = await findAgent(workspaceId, agentId);
  // Only the click that really changes something is recorded, so a double click leaves one audit entry.
  const paused = await Agent.findOneAndUpdate(
    { _id: agent._id, workspaceId, active: { $ne: false } },
    { $set: { active: false, pausedBy: actor.name, pausedAt: new Date(), pausedReason: reason, blockedWhilePaused: 0 } },
    { new: true }
  ).lean<AgentDoc>();
  if (!paused) return findAgent(workspaceId, agentId);
  await recordAuditEvent({ workspaceId, type: "agent_paused", actor, summary: `Paused the agent ${paused.name}${reason ? `. ${reason}` : ""}` });
  return paused;
}

export async function resumeAgent(workspaceId: Types.ObjectId, agentId: string, actor: Actor) {
  const agent = await findAgent(workspaceId, agentId);
  const before = await Agent.findOneAndUpdate(
    { _id: agent._id, workspaceId, active: false },
    { $set: { active: true, pausedBy: "", pausedReason: "", resumedAt: new Date(), blockedWhilePaused: 0 }, $unset: { pausedAt: 1 } },
    { new: false }
  ).lean<AgentDoc>();
  if (before) {
    const attempts = before.blockedWhilePaused || 0;
    const detail = attempts ? ` (it was refused ${attempts} ${attempts === 1 ? "time" : "times"} while paused)` : "";
    await recordAuditEvent({ workspaceId, type: "agent_resumed", actor, summary: `Resumed the agent ${before.name}${detail}` });
  }
  return findAgent(workspaceId, agentId);
}
