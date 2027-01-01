import { Types } from "mongoose";
import { DEFAULT_SAFETY_STOP_REFUSALS, DEFAULT_SAFETY_STOP_REQUESTS, SAFETY_STOP_MINUTES } from "../../constants";
import { ActionRecord } from "../../models/actionRecord.model";
import { Agent, AgentDoc } from "../../models/agent.model";
import { AuditEvent } from "../../models/auditEvent.model";
import { Workspace } from "../../models/workspace.model";
import { Actor, recordAuditEvent, SYSTEM_ACTOR } from "../audit/audit.service";
import { notifySafetyStop } from "../slack/slack.service";
import { pauseAgent } from "./agentPause.service";

// ---------------------------------------------------------------------------
// The safety stop: an agent that behaves strangely is paused without waiting for a person to notice (the idea of a
// circuit breaker). It uses plain counting, never AI, and looks at one agent's last few minutes for two signs:
//   - many refused requests: the agent keeps trying what the rules do not allow
//   - many requests of any kind: the agent is probably stuck in a loop
// Then it presses the same Pause button an admin has. Only a person can press Resume, and counting starts again there.
// It is off until an admin turns it on (Rules screen), and every stop is in the audit log and in Slack.
// ---------------------------------------------------------------------------

type AgentIdentity = Pick<AgentDoc, "_id" | "workspaceId" | "name">;

export interface SafetyStopSettings {
  enabled: boolean;
  maxRefusals: number;
  maxRequests: number;
}

const SAFETY_STOP_ACTOR: Actor = { ...SYSTEM_ACTOR, name: "Safety stop" };

export async function getSafetyStopSettings(workspaceId: Types.ObjectId): Promise<SafetyStopSettings> {
  const workspace = await Workspace.findById(workspaceId).select("safetyStop").lean();
  return {
    enabled: workspace?.safetyStop?.enabled || false,
    maxRefusals: workspace?.safetyStop?.maxRefusals || DEFAULT_SAFETY_STOP_REFUSALS,
    maxRequests: workspace?.safetyStop?.maxRequests || DEFAULT_SAFETY_STOP_REQUESTS,
  };
}

// Counting starts at the last Resume, so an agent a person has just let back in is not stopped again for old mistakes.
async function countingFrom(agent: AgentIdentity) {
  const windowStart = new Date(Date.now() - SAFETY_STOP_MINUTES * 60 * 1000);
  const current = await Agent.findById(agent._id).select("resumedAt").lean();
  return current?.resumedAt && current.resumedAt > windowStart ? current.resumedAt : windowStart;
}

async function stop(agent: AgentIdentity, reason: string) {
  const workspaceId = agent.workspaceId as Types.ObjectId;
  const paused = await pauseAgent(workspaceId, String(agent._id), SAFETY_STOP_ACTOR, reason);
  if (paused.pausedReason === reason) notifySafetyStop(workspaceId, agent.name, reason);
}

/** Before a new request. One agent in a loop is stopped here, before this request does anything. */
export async function stopIfTooBusy(agent: AgentIdentity) {
  const workspaceId = agent.workspaceId as Types.ObjectId;
  const { enabled, maxRequests } = await getSafetyStopSettings(workspaceId);
  if (!enabled) return;
  const requests = await ActionRecord.countDocuments({ workspaceId, agentId: agent._id, createdAt: { $gte: await countingFrom(agent) } });
  if (requests >= maxRequests) await stop(agent, `It sent ${requests} requests in ${SAFETY_STOP_MINUTES} minutes.`);
}

/** After a refusal. */
export async function stopAfterRefusals(agent: AgentIdentity) {
  const workspaceId = agent.workspaceId as Types.ObjectId;
  const { enabled, maxRefusals } = await getSafetyStopSettings(workspaceId);
  if (!enabled) return;
  const since = { $gte: await countingFrom(agent) };
  const [refused, unregistered] = await Promise.all([
    ActionRecord.countDocuments({ workspaceId, agentId: agent._id, status: "denied", createdAt: since }),
    // An action that is not registered never becomes a record; the attempt is only in the audit log, under the agent's own id.
    AuditEvent.countDocuments({ workspaceId, type: "action_denied", "actor.id": String(agent._id), createdAt: since }),
  ]);
  const refusals = refused + unregistered;
  if (refusals >= maxRefusals) await stop(agent, `The rules refused ${refusals} of its requests in ${SAFETY_STOP_MINUTES} minutes.`);
}

export async function changeSafetyStop(workspaceId: Types.ObjectId, settings: SafetyStopSettings, actor: Actor) {
  const before = await getSafetyStopSettings(workspaceId);
  await Workspace.updateOne({ _id: workspaceId }, { $set: { safetyStop: settings } });
  if (JSON.stringify(before) !== JSON.stringify(settings)) {
    await recordAuditEvent({
      workspaceId,
      type: "settings_updated",
      actor,
      summary: settings.enabled
        ? `Turned on the safety stop: an agent is paused after ${settings.maxRefusals} refused requests or ${settings.maxRequests} requests in ${SAFETY_STOP_MINUTES} minutes`
        : "Turned off the safety stop",
    });
  }
  return settings;
}
