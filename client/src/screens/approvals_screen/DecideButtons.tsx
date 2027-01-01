import { useState } from "react";
import { DisplayButton } from "components/display_components";

interface DecideButtonsProps {
  id: string;
  canDecide: boolean;
  approveLabel: string;
  approving: boolean;
  rejecting: boolean;
  onApprove: () => void;
  onReject: (note: string) => void;
}

// Approve, or reject with an optional note. The same for one action and for a whole plan.
export const DecideButtons = ({ id, canDecide, approveLabel, approving, rejecting, onApprove, onReject }: DecideButtonsProps) => {
  const [askingNote, setAskingNote] = useState(false);
  const [note, setNote] = useState("");
  const busy = approving || rejecting;

  if (!canDecide) return <p className="mt-5 text-sm text-ink-faint">Only managers and admins can approve or reject.</p>;

  if (askingNote) {
    return (
      <div className="mt-5 flex flex-col gap-3">
        <label htmlFor={`note-${id}`} className="field-label">
          Note for the team (optional)
        </label>
        <input
          id={`note-${id}`}
          className="field-input"
          placeholder="For example: customer already rebooked"
          value={note}
          maxLength={300}
          onChange={(event) => setNote(event.target.value)}
          autoFocus
        />
        <div className="flex flex-wrap gap-2">
          <DisplayButton variant="danger" loading={rejecting} onClick={() => onReject(note)}>
            Reject request
          </DisplayButton>
          <DisplayButton variant="ghost" onClick={() => setAskingNote(false)} disabled={busy}>
            Go back
          </DisplayButton>
        </div>
      </div>
    );
  }

  return (
    <div className="mt-5 flex flex-wrap gap-2">
      <DisplayButton variant="primary" size="lg" loading={approving} disabled={busy} onClick={onApprove}>
        {approveLabel}
      </DisplayButton>
      <DisplayButton size="lg" disabled={busy} onClick={() => setAskingNote(true)}>
        Reject
      </DisplayButton>
    </div>
  );
};
