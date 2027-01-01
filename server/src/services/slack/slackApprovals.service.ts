import { Types } from "mongoose";
import { z } from "zod";
import { AppError } from "../../helpers/errors";
import { ActionPlan } from "../../models/actionPlan.model";
import { ActionRecord } from "../../models/actionRecord.model";
import { User } from "../../models/user.model";
import { Workspace } from "../../models/workspace.model";
import { logger, serializeError } from "../../utils/logger";
import { approveAction, rejectAction } from "../actions/guard.service";
import { approvePlan, rejectPlan } from "../actions/plan.service";
import { isUserActive } from "../auth/auth.service";
import { APPROVE_ACTION_ID, APPROVE_PLAN_ID, callSlack, isSlackConfigured, REJECT_ACTION_ID, REJECT_PLAN_ID, SlackApiError } from "./slack.service";

const BUTTONS = [APPROVE_ACTION_ID, REJECT_ACTION_ID, APPROVE_PLAN_ID, REJECT_PLAN_ID];

// ---------------------------------------------------------------------------
// Slack approvals, inbound side: a person clicks Approve / Reject in Slack.
// We never trust the click alone. The Slack user is mapped to an AgentGuard user
// by email, must be an admin or manager of the SAME workspace, and the click must
// come from that workspace's own channel. Then the normal approveAction /
// rejectAction run, so separation of duties and the atomic state change still apply.
// ---------------------------------------------------------------------------

// Only the parts of Slack's block_actions payload that we use.
const interactionSchema = z.object({
  type: z.literal("block_actions"),
  user: z.object({ id: z.string().min(1) }),
  channel: z.object({ id: z.string().min(1) }),
  response_url: z.string().optional(),
  actions: z
    .array(z.object({ action_id: z.string(), value: z.string().optional() }))
    .min(1),
});

export function parseInteractionPayload(rawBody: Buffer) {
  const payload = new URLSearchParams(rawBody.toString("utf8")).get("payload");
  if (!payload) return null;
  try {
    const parsed = interactionSchema.safeParse(JSON.parse(payload));
    return parsed.success ? parsed.data : null;
  } catch {
    return null;
  }
}

type Interaction = z.infer<typeof interactionSchema>;

// Only the person who clicked sees this ("ephemeral"). Slack gives us a one-time URL for it.
async function replyOnlyToClicker(responseUrl: string | undefined, text: string) {
  if (!responseUrl) return;
  try {
    // The payload is signed by Slack, but still only ever post back to Slack itself.
    if (new URL(responseUrl).hostname !== "hooks.slack.com") return;
    await fetch(responseUrl, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ response_type: "ephemeral", replace_original: false, text }),
      signal: AbortSignal.timeout(5000),
    });
  } catch (err) {
    logger.warn("slack reply to clicker failed", serializeError(err));
  }
}

async function findSlackEmail(slackUserId: string): Promise<string> {
  try {
    const result = await callSlack("users.info", { user: slackUserId });
    return (result.user?.profile?.email || "").toLowerCase().trim();
  } catch (err) {
    // A user Slack does not know is an answer ("no email"), not a crash.
    if (err instanceof SlackApiError && err.code === "user_not_found") return "";
    throw err;
  }
}

export async function handleSlackInteraction(interaction: Interaction): Promise<void> {
  if (!isSlackConfigured()) return;
  const clicked = interaction.actions.find((action) => BUTTONS.includes(action.action_id));
  if (!clicked || !clicked.value || !Types.ObjectId.isValid(clicked.value)) return;
  const reply = (text: string) => replyOnlyToClicker(interaction.response_url, text);

  try {
    const isPlan = clicked.action_id === APPROVE_PLAN_ID || clicked.action_id === REJECT_PLAN_ID;
    // The action (or plan) id is the only way in, so this is the one lookup before we know the workspace.
    // Everything after it is filtered by that workspace.
    const action = isPlan
      ? await ActionPlan.findById(clicked.value).select("workspaceId").lean()
      : await ActionRecord.findById(clicked.value).select("workspaceId").lean();
    if (!action) return reply("That request no longer exists.");
    const workspaceId = action.workspaceId as Types.ObjectId;

    const workspace = await Workspace.findById(workspaceId).select("slackChannelId").lean();
    if (!workspace?.slackChannelId || workspace.slackChannelId !== interaction.channel.id) {
      return reply("This request can only be decided in its own company's approval channel.");
    }

    const email = await findSlackEmail(interaction.user.id);
    if (!email) return reply("We could not read your email from Slack, so we cannot tell who you are.");

    const user = await User.findOne({ workspaceId, email }).lean();
    if (!user) return reply("Your Slack email does not match a person in AgentGuard for this company.");
    if (!isUserActive(user)) return reply("Your AgentGuard account has been turned off. Please ask an admin at your company.");
    if (user.role !== "admin" && user.role !== "manager") return reply("Only managers and admins can approve or reject requests.");

    const actor = { type: "user" as const, id: String(user._id), name: user.name, email: user.email };
    if (clicked.action_id === APPROVE_ACTION_ID) {
      await approveAction(workspaceId, clicked.value, actor);
    } else if (clicked.action_id === APPROVE_PLAN_ID) {
      await approvePlan(workspaceId, clicked.value, actor);
    } else if (isPlan) {
      await rejectPlan(workspaceId, clicked.value, actor, "Rejected in Slack");
    } else {
      await rejectAction(workspaceId, clicked.value, actor, "Rejected in Slack");
    }
    // The message itself is updated by guard.service (same path as a web decision).
  } catch (err) {
    if (err instanceof AppError) return reply(err.message);
    // Ids only: Slack user ids and action ids are opaque, names and emails are not logged.
    logger.error("slack interaction failed", { actionId: clicked.value, slackUserId: interaction.user.id, ...serializeError(err) });
    return reply("Something went wrong on our side. Please try again in the web app.");
  }
}
