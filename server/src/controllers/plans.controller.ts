import { Request, Response } from "express";
import { z } from "zod";
import { PLAN_STATUSES } from "../constants";
import { successResponseWithData } from "../helpers/response";
import { getRequestUser, userActor } from "../middlewares/auth.middleware";
import { approvePlan, getPlan, listPlans, rejectPlan, toPlanDto, undoPlan } from "../services/actions/plan.service";
import { rejectActionSchema } from "./actions.controller";

// Plans, for the people who decide them. Agents use /agent/plans (see agentApi.controller).

export const listPlansQuerySchema = z.object({
  status: z.enum(PLAN_STATUSES).optional(),
  limit: z.coerce.number().int().min(1).max(100).optional(),
});

export async function getPlans(_req: Request, res: Response) {
  const user = getRequestUser(res);
  const plans = await listPlans(user.workspaceId, res.locals.query as z.infer<typeof listPlansQuerySchema>);
  return successResponseWithData(res, "Plans.", plans.map(toPlanDto));
}

export async function getPlanDetail(req: Request, res: Response) {
  const user = getRequestUser(res);
  return successResponseWithData(res, "Plan.", toPlanDto(await getPlan(user.workspaceId, req.params.id)));
}

const APPROVED_MESSAGES: Record<string, string> = {
  done: "Approved. Every step is done.",
  rolled_back: "Approved, but a step failed. Everything was put back.",
  needs_attention: "Approved, but the plan stopped. Please look at it.",
};

export async function approve(req: Request, res: Response) {
  const user = getRequestUser(res);
  const plan = await approvePlan(user.workspaceId, req.params.id, userActor(user));
  return successResponseWithData(res, APPROVED_MESSAGES[plan.plan.status] || "Approved.", toPlanDto(plan));
}

export async function reject(req: Request, res: Response) {
  const user = getRequestUser(res);
  const { note } = res.locals.body as z.infer<typeof rejectActionSchema>;
  return successResponseWithData(res, "Rejected. The agent will be told.", toPlanDto(await rejectPlan(user.workspaceId, req.params.id, userActor(user), note)));
}

export async function undo(req: Request, res: Response) {
  const user = getRequestUser(res);
  const plan = await undoPlan(user.workspaceId, req.params.id, userActor(user));
  const message = plan.plan.status === "undone" ? "The plan is undone." : "Some steps could not be undone. Please look at the plan.";
  return successResponseWithData(res, message, toPlanDto(plan));
}
