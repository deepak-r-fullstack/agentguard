import { FormEvent, useEffect, useState } from "react";
import { DisplayButton } from "components/display_components";
import { useSafetyStop, useSaveSafetyStop } from "utils/hooks/useAgentGuardQueries";

// Pauses an agent that behaves strangely, without waiting for a person. Everyone sees it; only admins change it.
export const SafetyStopCard = ({ isAdmin }: { isAdmin: boolean }) => {
  const { data } = useSafetyStop();
  const save = useSaveSafetyStop();
  const [enabled, setEnabled] = useState(false);
  const [refusals, setRefusals] = useState("");
  const [requests, setRequests] = useState("");

  useEffect(() => {
    if (!data) return;
    setEnabled(data.enabled);
    setRefusals(String(data.maxRefusals));
    setRequests(String(data.maxRequests));
  }, [data]);

  if (!data) return null;

  const next = { enabled, maxRefusals: Number(refusals), maxRequests: Number(requests) };
  const inRange = (value: number, min: number, max: number) => Number.isInteger(value) && value >= min && value <= max;
  const valid = inRange(next.maxRefusals, 2, 100) && inRange(next.maxRequests, 5, 1000);
  const changed = next.enabled !== data.enabled || next.maxRefusals !== data.maxRefusals || next.maxRequests !== data.maxRequests;

  const onSubmit = (event: FormEvent) => {
    event.preventDefault();
    if (valid && changed) save.mutate(next);
  };

  return (
    <section className="mb-8 rounded-lg border border-line bg-sheet p-5">
      <h2 className="text-base font-semibold">Safety stop</h2>
      <p className="mt-1 text-sm text-ink-soft">
        Pauses an agent by itself when something looks wrong: your rules keep refusing it, or it sends far too many requests. Only an admin can let it work again.
      </p>
      {isAdmin ? (
        <form onSubmit={onSubmit} className="mt-3 flex flex-wrap items-end gap-x-4 gap-y-3">
          <label className="flex basis-full cursor-pointer items-center gap-2 text-sm font-medium">
            <input type="checkbox" className="h-5 w-5 accent-brand" checked={enabled} onChange={(event) => setEnabled(event.target.checked)} />
            Use the safety stop
          </label>
          {enabled && (
            <>
              <div>
                <label htmlFor="safety-stop-refusals" className="field-label">
                  Refused requests in 10 minutes
                </label>
                <input id="safety-stop-refusals" className="field-input w-28" type="number" inputMode="numeric" min={2} max={100} value={refusals} onChange={(event) => setRefusals(event.target.value)} />
              </div>
              <div>
                <label htmlFor="safety-stop-requests" className="field-label">
                  Requests of any kind in 10 minutes
                </label>
                <input id="safety-stop-requests" className="field-input w-28" type="number" inputMode="numeric" min={5} max={1000} value={requests} onChange={(event) => setRequests(event.target.value)} />
              </div>
            </>
          )}
          <DisplayButton type="submit" variant="primary" loading={save.isPending} disabled={!valid || !changed}>
            Save
          </DisplayButton>
        </form>
      ) : (
        <p className="mt-2 text-sm">
          {data.enabled ? (
            <>
              <strong>On.</strong> An agent is paused after {data.maxRefusals} refused requests, or {data.maxRequests} requests of any kind, in 10 minutes.
            </>
          ) : (
            <>
              <strong>Off.</strong> An admin can turn it on.
            </>
          )}
        </p>
      )}
    </section>
  );
};
