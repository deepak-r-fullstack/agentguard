import { Request, Response } from "express";
import { z } from "zod";
import { MAX_APPROVAL_EXPIRY_HOURS, MIN_APPROVAL_EXPIRY_HOURS } from "../constants";
import { NotFoundError } from "../helpers/errors";
import { successResponseWithData } from "../helpers/response";
import { getRequestUser, userActor } from "../middlewares/auth.middleware";
import { changeSafetyStop, getSafetyStopSettings } from "../services/agents/safetyStop.service";
import { changeApprovalExpiryHours, getApprovalExpiryHours } from "../services/approvals/approvalExpiry.service";

// Everyone can read these settings; only admins change them (Rules screen).

export const approvalSettingsSchema = z.object({
  approvalExpiryHours: z
    .number({ invalid_type_error: "Enter a whole number of hours." })
    .int("Enter a whole number of hours.")
    .min(MIN_APPROVAL_EXPIRY_HOURS, `Approvals must wait at least ${MIN_APPROVAL_EXPIRY_HOURS} hour.`)
    .max(MAX_APPROVAL_EXPIRY_HOURS, `Approvals can wait at most ${MAX_APPROVAL_EXPIRY_HOURS} hours (30 days).`),
});

export async function getApprovalSettings(_req: Request, res: Response) {
  const user = getRequestUser(res);
  return successResponseWithData(res, "Approval settings.", { approvalExpiryHours: await getApprovalExpiryHours(user.workspaceId) });
}

export async function saveApprovalSettings(_req: Request, res: Response) {
  const user = getRequestUser(res);
  const { approvalExpiryHours } = res.locals.body as z.infer<typeof approvalSettingsSchema>;
  const saved = await changeApprovalExpiryHours(user.workspaceId, approvalExpiryHours, userActor(user));
  if (saved === null) throw new NotFoundError("We could not find your company.");
  return successResponseWithData(res, "Saved. New requests will wait this long before they expire.", { approvalExpiryHours: saved });
}

// When an agent is paused without waiting for a person.
export const safetyStopSchema = z.object({
  enabled: z.boolean(),
  maxRefusals: z.number().int("Enter a whole number.").min(2, "Use at least 2 refused requests.").max(100, "Use at most 100 refused requests."),
  maxRequests: z.number().int("Enter a whole number.").min(5, "Use at least 5 requests.").max(1000, "Use at most 1,000 requests."),
});

export async function getSafetyStop(_req: Request, res: Response) {
  const user = getRequestUser(res);
  return successResponseWithData(res, "Safety stop.", await getSafetyStopSettings(user.workspaceId));
}

export async function saveSafetyStop(_req: Request, res: Response) {
  const user = getRequestUser(res);
  const saved = await changeSafetyStop(user.workspaceId, res.locals.body as z.infer<typeof safetyStopSchema>, userActor(user));
  return successResponseWithData(res, saved.enabled ? "Saved. The safety stop is on." : "Saved. The safety stop is off.", saved);
}
