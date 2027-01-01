import { useState } from "react";
import { Link } from "react-router-dom";
import { KeyRound, Pause, Play, Plus } from "lucide-react";
import { DisplayButton, DisplayCopyBox, DisplayError, DisplayLoading, DisplayPageHeader } from "components/display_components";
import { useAgents, useRotateAgentKey, useSetAgentPaused } from "utils/hooks/useAgentGuardQueries";
import { getErrorMessage } from "utils/services/api_services/apiClient";
import { timeAgo } from "utils/helper_functions/format";
import { API_ADDRESS } from "utils/helper_functions/apiAddress";
import { AddAgentForm } from "./AddAgentForm";

// Admins stop an agent here in an emergency, and make its keys.
// They add an agent here and paste its key into it. The full key is shown only once.
export const AgentsScreen = () => {
  const { data, isLoading, error, refetch } = useAgents();
  const rotate = useRotateAgentKey();
  const setPaused = useSetAgentPaused();
  const [newKey, setNewKey] = useState<{ name: string; apiKey: string } | null>(null);
  const [adding, setAdding] = useState(false);

  const keyToShow = newKey?.apiKey || "YOUR_AGENT_KEY";
  const testExample = `curl ${API_ADDRESS}/agent/catalog -H "x-agent-key: ${keyToShow}"`;
  const actionExample = `curl -X POST ${API_ADDRESS}/agent/actions \\
  -H "content-type: application/json" \\
  -H "x-agent-key: ${keyToShow}" \\
  -d '{"action":"booking.cancel","params":{"bookingCode":"BK-1003"},
       "reason":"Customer asked in chat","onBehalfOf":"Ravi (support team)",
       "idempotencyKey":"chat-4821-cancel-1"}'`;
  const planExample = `curl -X POST ${API_ADDRESS}/agent/plans \\
  -H "content-type: application/json" \\
  -H "x-agent-key: ${keyToShow}" \\
  -d '{"title":"Give Ananya 10% off and tell her","onBehalfOf":"Ravi (support team)",
       "idempotencyKey":"chat-4821-plan-1","steps":[
         {"action":"booking.applyDiscount","params":{"bookingCode":"BK-1003","percent":10}},
         {"action":"notification.sendEmail","params":{"customerCode":"CU-103","subject":"Good news","body":"Hello Ananya, you have 10% off."}}]}'`;

  return (
    <>
      <DisplayPageHeader
        title="Agents"
        description="If an agent does something wrong, pause it. It stops at once, and nothing it asked for can run until you resume it."
        actions={
          !adding && (
            <DisplayButton variant="primary" icon={<Plus className="h-4 w-4" aria-hidden />} onClick={() => setAdding(true)}>
              Add agent
            </DisplayButton>
          )
        }
      />
      {adding && (
        <AddAgentForm
          onAdded={(agent) => {
            setNewKey(agent);
            setAdding(false);
          }}
          onCancel={() => setAdding(false)}
        />
      )}
      {isLoading && <DisplayLoading label="Loading agents" />}
      {error && <DisplayError message={getErrorMessage(error)} onRetry={() => refetch()} />}

      {newKey && (
        <div className="mb-6 rounded-lg border border-done/40 bg-done-tint p-5" role="status">
          <p className="font-semibold">New key for {newKey.name}. Copy it now; you will not see it again.</p>
          <DisplayCopyBox text={newKey.apiKey} copiedMessage="Key copied." />
          <p className="mt-3 text-sm text-ink-soft">
            A key is like a password for the agent. Give it only to that agent. The examples below already use it.
          </p>
          <DisplayButton className="mt-3" onClick={() => setNewKey(null)}>
            I have copied it
          </DisplayButton>
        </div>
      )}

      {data && (
        <ul className="divide-y divide-line rounded-lg border border-line bg-sheet">
          {data.map((agent) => (
            <li key={agent.id} className="flex flex-col gap-3 px-5 py-4 sm:flex-row sm:items-center sm:justify-between">
              <div>
                <div className="flex flex-wrap items-center gap-2">
                  <p className="font-semibold">{agent.name}</p>
                  <span className={`rounded-full px-2.5 py-0.5 text-xs font-semibold ${agent.active ? "bg-done-tint text-done" : "bg-refused-tint text-refused"}`}>
                    {agent.active ? "Working" : "Paused"}
                  </span>
                </div>
                <p className="text-sm text-ink-soft">{agent.description}</p>
                {!agent.active && (
                  <p className="mt-1 text-sm text-refused">
                    Paused{agent.pausedBy ? ` by ${agent.pausedBy}` : ""}
                    {agent.pausedAt ? `, ${timeAgo(agent.pausedAt)}` : ""}. {agent.pausedReason && `${agent.pausedReason} `}
                    {agent.blockedWhilePaused > 0
                      ? `It tried to act ${agent.blockedWhilePaused} ${agent.blockedWhilePaused === 1 ? "time" : "times"} since then, and was refused.`
                      : "It has not tried to do anything since then."}
                  </p>
                )}
                <p className="mt-1 text-xs text-ink-faint">Key starts with {agent.apiKeyPreview}</p>
              </div>
              <div className="flex shrink-0 flex-wrap gap-2">
                <DisplayButton
                  variant={agent.active ? "danger" : "primary"}
                  icon={agent.active ? <Pause className="h-4 w-4" aria-hidden /> : <Play className="h-4 w-4" aria-hidden />}
                  loading={setPaused.isPending && setPaused.variables?.id === agent.id}
                  onClick={() => setPaused.mutate({ id: agent.id, paused: agent.active })}
                  aria-label={`${agent.active ? "Pause" : "Resume"} ${agent.name}`}
                >
                  {agent.active ? "Pause agent" : "Resume agent"}
                </DisplayButton>
                <DisplayButton
                  icon={<KeyRound className="h-4 w-4" aria-hidden />}
                  loading={rotate.isPending && rotate.variables === agent.id}
                  onClick={() =>
                    rotate.mutate(agent.id, {
                      onSuccess: (response) => setNewKey({ name: response.data.name, apiKey: response.data.apiKey }),
                    })
                  }
                >
                  Create a new key
                </DisplayButton>
              </div>
            </li>
          ))}
        </ul>
      )}

      <section className="mt-8">
        <h2 className="text-lg font-semibold">Connect your own agent</h2>
        <p className="mt-1 text-ink-soft">
          Your agent sends each action to AgentGuard instead of calling your systems directly. Give these steps to the person who builds your agent.
        </p>

        <h3 className="mt-5 font-semibold">1. Get a key</h3>
        <p className="mt-1 text-ink-soft">
          Press <strong>Add agent</strong> above. For an agent already in the list, press <strong>Create a new key</strong>; its old key then stops working.
        </p>

        <h3 className="mt-5 font-semibold">2. Check the connection</h3>
        <p className="mt-1 text-ink-soft">This only lists what the agent may ask for. It changes nothing.</p>
        <DisplayCopyBox text={testExample} copiedMessage="Test copied." />

        <h3 className="mt-5 font-semibold">3. Send an action</h3>
        <p className="mt-1 text-ink-soft">
          This one is real: it asks to cancel a booking, and your rules decide. The answer says <strong>done</strong>, <strong>pending_approval</strong> (waiting for a person) or{" "}
          <strong>denied</strong> (blocked by a rule).
        </p>
        <DisplayCopyBox text={actionExample} copiedMessage="Example copied." />

        <h3 className="mt-5 font-semibold">4. Send several actions as one plan</h3>
        <p className="mt-1 text-ink-soft">
          When actions belong together, send them to <strong>/agent/plans</strong>. A person approves once, the steps run in order, and if one fails the steps before it are put back.
        </p>
        <DisplayCopyBox text={planExample} copiedMessage="Example copied." />

        <p className="mt-5 text-ink-soft">
          Using Claude, Cursor or another AI tool? Follow the steps on{" "}
          <Link to="/connections" className="font-semibold text-brand underline">
            Connections
          </Link>{" "}
          instead. No code is needed there.
        </p>
      </section>
    </>
  );
};
