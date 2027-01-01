import { Types } from "mongoose";
import { ActionPlan, ActionPlanDoc } from "../../models/actionPlan.model";
import { ActionRecord, ActionRecordDoc } from "../../models/actionRecord.model";
import { Agent } from "../../models/agent.model";
import { actionRegistry } from "./actionRegistry";
import { toActionDto } from "./guard.service";

// The Home page: what needs a person now, what was blocked today, and what can still be put back. Read-only.

const SHOWN = 3;
const UNDO_WINDOW_DAYS = 7;

export async function getHomeSummary(workspaceId: Types.ObjectId, startOfToday: Date) {
  const undoableActions = Object.values(actionRegistry)
    .filter((definition) => definition.undo)
    .map((definition) => definition.key);
  const waiting = { workspaceId, status: "pending_approval" as const };
  const blocked = { workspaceId, status: "denied" as const, createdAt: { $gte: startOfToday } };
  const undoable = {
    workspaceId,
    status: "done" as const,
    action: { $in: undoableActions },
    plan: null, // a plan is undone as a whole, from Activity
    createdAt: { $gte: new Date(Date.now() - UNDO_WINDOW_DAYS * 86400000) },
  };
  // Waiting requests come oldest first (they expire first); everything else newest first.
  const list = (filter: object, direction: 1 | -1) =>
    ActionRecord.find(filter).sort({ createdAt: direction, _id: direction }).limit(SHOWN).lean<ActionRecordDoc[]>();

  const [waitingCount, blockedCount, undoableCount, waitingItems, blockedItems, undoableItems, pausedAgents, planCount, plans] = await Promise.all([
    ActionRecord.countDocuments(waiting),
    ActionRecord.countDocuments(blocked),
    ActionRecord.countDocuments(undoable),
    list(waiting, 1),
    list(blocked, -1),
    list(undoable, -1),
    Agent.find({ workspaceId, active: false }).sort({ name: 1 }).select("name").lean(),
    ActionPlan.countDocuments(waiting),
    ActionPlan.find(waiting).sort({ createdAt: 1, _id: 1 }).limit(SHOWN).lean<ActionPlanDoc[]>(),
  ]);
  return {
    waiting: {
      count: waitingCount + planCount,
      items: waitingItems.map(toActionDto),
      plans: plans.map((plan) => ({ id: String(plan._id), title: plan.title, steps: plan.steps.length, agentName: plan.agentName, expiresAt: plan.expiresAt })),
    },
    blockedToday: { count: blockedCount, items: blockedItems.map(toActionDto) },
    undoable: { count: undoableCount, days: UNDO_WINDOW_DAYS, items: undoableItems.map(toActionDto) },
    pausedAgents: pausedAgents.map((agent) => agent.name),
  };
}
