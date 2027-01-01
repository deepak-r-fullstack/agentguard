import { Request, Response } from "express";
import { z } from "zod";
import { successResponseWithData } from "../helpers/response";
import { getRequestUser, userActor } from "../middlewares/auth.middleware";
import { Agent, AgentDoc } from "../models/agent.model";
import { rotateAgentKey } from "../services/auth/auth.service";
import { addAgent } from "../services/agents/addAgent.service";
import { pauseAgent, resumeAgent } from "../services/agents/agentPause.service";
import { NotFoundError } from "../helpers/errors";

// Admin screen data for the agents allowed to call AgentGuard.

export const addAgentSchema = z.object({
  name: z.string().trim().min(2, "Please give the agent a name.").max(60),
  description: z.string().trim().max(200).optional().default(""),
});

function toAgentDto(agent: AgentDoc) {
  const paused = agent.active === false;
  return {
    id: String(agent._id),
    name: agent.name,
    description: agent.description,
    apiKeyPreview: agent.apiKeyPreview,
    active: !paused,
    pausedBy: paused ? agent.pausedBy || "" : "",
    pausedAt: paused ? agent.pausedAt : undefined,
    pausedReason: paused ? agent.pausedReason || "" : "",
    blockedWhilePaused: paused ? agent.blockedWhilePaused || 0 : 0,
  };
}

export async function getAgents(_req: Request, res: Response) {
  const user = getRequestUser(res);
  const agents = await Agent.find({ workspaceId: user.workspaceId }).sort({ name: 1 }).lean<AgentDoc[]>();
  return successResponseWithData(
    res,
    "Agents.",
    agents.map(toAgentDto)
  );
}

// The key is in this answer and never again, like a rotated key.
export async function add(_req: Request, res: Response) {
  const user = getRequestUser(res);
  const { agent, apiKey } = await addAgent(user.workspaceId, res.locals.body as z.infer<typeof addAgentSchema>, userActor(user));
  return successResponseWithData(res, `${agent.name} was added. Copy its key now; it will not be shown again.`, { agent: toAgentDto(agent), apiKey }, 201);
}

// The emergency stop, and turning the agent back on.
export async function pause(req: Request, res: Response) {
  const user = getRequestUser(res);
  const agent = await pauseAgent(user.workspaceId, req.params.id, userActor(user));
  return successResponseWithData(res, `${agent.name} is paused. It cannot do anything until you resume it.`, toAgentDto(agent));
}

export async function resume(req: Request, res: Response) {
  const user = getRequestUser(res);
  const agent = await resumeAgent(user.workspaceId, req.params.id, userActor(user));
  return successResponseWithData(res, `${agent.name} can work again. Your rules still apply.`, toAgentDto(agent));
}

// Shows the new key ONCE. Only its hash is stored, so it cannot be shown again later.
export async function rotateKey(req: Request, res: Response) {
  const user = getRequestUser(res);
  const rotated = await rotateAgentKey(user.workspaceId, req.params.id);
  if (!rotated) throw new NotFoundError("That agent was not found.");
  return successResponseWithData(res, "New key created. Copy it now — it will not be shown again.", {
    id: String(rotated.agent._id),
    name: rotated.agent.name,
    apiKey: rotated.apiKey,
  });
}
