import { FormEvent, useState } from "react";
import { DisplayButton } from "components/display_components";
import { useAddAgent } from "utils/hooks/useAgentGuardQueries";

interface AddAgentFormProps {
  onAdded: (agent: { name: string; apiKey: string }) => void;
  onCancel: () => void;
}

export const AddAgentForm = ({ onAdded, onCancel }: AddAgentFormProps) => {
  const addAgent = useAddAgent();
  const [name, setName] = useState("");
  const [description, setDescription] = useState("");

  const submit = (event: FormEvent) => {
    event.preventDefault();
    addAgent.mutate({ name, description }, { onSuccess: (response) => onAdded({ name: response.data.agent.name, apiKey: response.data.apiKey }) });
  };

  return (
    <form onSubmit={submit} className="mb-6 rounded-lg border border-brand/30 bg-sheet p-5">
      <h2 className="text-lg font-semibold">Add an agent</h2>
      <div className="mt-3 grid gap-4 sm:grid-cols-2">
        <div>
          <label htmlFor="agent-name" className="field-label">
            Name
          </label>
          <input id="agent-name" className="field-input" value={name} onChange={(event) => setName(event.target.value)} placeholder="Website chat bot" minLength={2} maxLength={60} autoComplete="off" autoFocus required />
        </div>
        <div>
          <label htmlFor="agent-description" className="field-label">
            What does it do? (optional)
          </label>
          <input id="agent-description" className="field-input" value={description} onChange={(event) => setDescription(event.target.value)} placeholder="Answers customers on our website" maxLength={200} autoComplete="off" />
        </div>
      </div>
      <p className="mt-3 text-sm text-ink-soft">Your rules apply to it straight away. You will see its key once, on the next step.</p>
      <div className="mt-3 flex flex-wrap gap-2">
        <DisplayButton type="submit" variant="primary" loading={addAgent.isPending} disabled={name.trim().length < 2}>
          Add agent
        </DisplayButton>
        <DisplayButton variant="ghost" onClick={onCancel} disabled={addAgent.isPending}>
          Cancel
        </DisplayButton>
      </div>
    </form>
  );
};
