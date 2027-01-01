import { Types } from "mongoose";
import { AppError } from "../../helpers/errors";
import { logger, serializeError } from "../../utils/logger";
import { ActionRecord, ActionRecordDoc } from "../../models/actionRecord.model";
import { Actor, recordAuditEvent } from "../audit/audit.service";
import { undoAction } from "./guard.service";

// ---------------------------------------------------------------------------
// Undo several actions in one go, for when an agent made many wrong changes. Every one goes through the ordinary
// undoAction, so each keeps its own checks and its own audit entry. One that cannot be undone never stops the others:
// the answer lists exactly what was put back and what was not, and why.
// ---------------------------------------------------------------------------

export const MAX_GROUP_UNDO = 50;

export interface UndoGroupItem {
  id: string;
  summary: string;
  undone: boolean;
  reason: string; // why not, in plain words; empty when it was undone
}

export async function undoActions(workspaceId: Types.ObjectId, actionIds: string[], user: Actor) {
  const ids = [...new Set(actionIds.map((id) => id.toLowerCase()))];
  // Newest first: when two actions changed the same record, the later one has to be undone before the earlier one fits again.
  const records = await ActionRecord.find({ _id: { $in: ids }, workspaceId })
    .sort({ executedAt: -1, _id: -1 })
    .select("summary")
    .lean<Pick<ActionRecordDoc, "_id" | "summary">[]>();

  const items: UndoGroupItem[] = [];
  // One after another, never at the same time, so the order above really holds.
  for (const record of records) {
    const id = String(record._id);
    try {
      await undoAction(workspaceId, id, user);
      items.push({ id, summary: record.summary, undone: true, reason: "" });
    } catch (err) {
      if (!(err instanceof AppError)) logger.error("group undo: one action failed", { actionId: id, ...serializeError(err) });
      items.push({ id, summary: record.summary, undone: false, reason: err instanceof AppError ? err.message : "Something went wrong. Please try this one again." });
    }
  }
  const found = new Set(items.map((item) => item.id));
  for (const id of ids) if (!found.has(id)) items.push({ id, summary: "Unknown action", undone: false, reason: "That action was not found." });

  const undone = items.filter((item) => item.undone).length;
  if (undone > 0) {
    await recordAuditEvent({ workspaceId, type: "group_undone", actor: user, summary: `Undid ${undone} of ${items.length} selected actions together` });
  }
  return { undone, notUndone: items.length - undone, items };
}
