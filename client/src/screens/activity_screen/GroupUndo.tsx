import { useState } from "react";
import { CheckCircle2, RotateCcw, XCircle } from "lucide-react";
import { DisplayButton } from "components/display_components";
import { AgentAction, UndoGroupResult } from "utils/types";

// Same limit as the server, so nobody picks more than one request can undo.
export const MAX_GROUP_UNDO = 50;

const actions = (count: number) => `${count} ${count === 1 ? "action" : "actions"}`;

interface GroupUndoBarProps {
  selectable: AgentAction[]; // everything on the screen that can be undone
  selectedCount: number;
  busy: boolean;
  onSelect: (ids: string[]) => void;
  onUndo: () => void;
  onCancel: () => void;
}

// Stays in view while the person picks. Undo asks once more, like the single Undo button.
export const GroupUndoBar = ({ selectable, selectedCount, busy, onSelect, onUndo, onCancel }: GroupUndoBarProps) => {
  const [confirming, setConfirming] = useState(false);
  const agentNames = [...new Set(selectable.map((item) => item.agentName))];
  const pick = (items: AgentAction[]) => {
    setConfirming(false);
    onSelect(items.slice(0, MAX_GROUP_UNDO).map((item) => item.id));
  };

  return (
    <section className="sticky top-0 z-10 mb-4 rounded-lg border border-brand/30 bg-brand-tint px-4 py-3" aria-label="Undo several actions">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <p className="font-semibold" role="status">
          {selectedCount === 0 ? "Tick the actions to undo" : `${actions(selectedCount)} selected`}
        </p>
        <div className="flex flex-wrap gap-2">
          {confirming && selectedCount > 0 ? (
            <>
              <DisplayButton variant="primary" loading={busy} onClick={onUndo}>
                Yes, undo {actions(selectedCount)}
              </DisplayButton>
              <DisplayButton variant="ghost" disabled={busy} onClick={() => setConfirming(false)}>
                Keep them
              </DisplayButton>
            </>
          ) : (
            <>
              <DisplayButton variant="primary" icon={<RotateCcw className="h-4 w-4" aria-hidden />} disabled={selectedCount === 0} onClick={() => setConfirming(true)}>
                Undo selected
              </DisplayButton>
              <DisplayButton variant="ghost" onClick={onCancel}>
                Cancel
              </DisplayButton>
            </>
          )}
        </div>
      </div>
      {selectable.length === 0 ? (
        <p className="mt-2 text-sm text-ink-soft">Nothing in this list can be undone. Choose Everything or Done above.</p>
      ) : (
        <div className="mt-2 flex flex-wrap items-center gap-x-4 gap-y-1 text-sm">
          <span className="text-ink-soft">Quick pick:</span>
          {agentNames.map((name) => (
            <button key={name} type="button" disabled={busy} onClick={() => pick(selectable.filter((item) => item.agentName === name))} className="font-semibold text-brand underline">
              All by {name}
            </button>
          ))}
          {selectedCount > 0 && (
            <button type="button" disabled={busy} onClick={() => pick([])} className="font-semibold text-brand underline">
              Clear
            </button>
          )}
          {selectable.length > MAX_GROUP_UNDO && <span className="text-ink-faint">Up to {MAX_GROUP_UNDO} at a time, newest first.</span>}
        </div>
      )}
    </section>
  );
};

// What really happened. The ones that could not be undone come first, because they still need a person.
export const GroupUndoResult = ({ result, onClose }: { result: UndoGroupResult; onClose: () => void }) => {
  const failed = result.items.filter((item) => !item.undone);
  const undone = result.items.filter((item) => item.undone);
  return (
    <section className={`mb-4 rounded-lg border bg-sheet p-5 ${failed.length ? "border-refused/40" : "border-done/40"}`} role="status" aria-label="Undo result">
      <div className="flex items-start justify-between gap-4">
        <h2 className="text-lg font-semibold">
          {failed.length === 0 ? `${actions(undone.length)} undone. Everything is back the way it was.` : `${undone.length} undone, ${failed.length} could not be undone.`}
        </h2>
        <DisplayButton variant="ghost" onClick={onClose}>
          Close
        </DisplayButton>
      </div>
      {failed.length > 0 && (
        <ul className="mt-3 flex flex-col gap-3">
          {failed.map((item) => (
            <li key={item.id} className="flex gap-2 text-sm">
              <XCircle className="mt-0.5 h-4 w-4 shrink-0 text-refused" aria-label="Not undone" />
              <span>
                {item.summary}
                <span className="block text-refused">{item.reason}</span>
              </span>
            </li>
          ))}
        </ul>
      )}
      {undone.length > 0 && (
        <details className="mt-3 text-sm" open={failed.length === 0 && undone.length <= 5}>
          <summary className="cursor-pointer text-ink-soft">Show what was undone</summary>
          <ul className="mt-2 flex flex-col gap-2">
            {undone.map((item) => (
              <li key={item.id} className="flex gap-2">
                <CheckCircle2 className="mt-0.5 h-4 w-4 shrink-0 text-done" aria-label="Undone" />
                {item.summary}
              </li>
            ))}
          </ul>
        </details>
      )}
    </section>
  );
};
