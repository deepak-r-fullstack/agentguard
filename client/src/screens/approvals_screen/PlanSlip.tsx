import { AlertTriangle, RotateCcw } from "lucide-react";
import { usePlanDecision } from "utils/hooks/useAgentGuardQueries";
import { timeAgo, timeUntil } from "utils/helper_functions/format";
import { ActionPlan } from "utils/types";
import { DecideButtons } from "./DecideButtons";

// The approval slip for a plan: every step on one card, in order, and one decision for all of them.
export const PlanSlip = ({ plan, canDecide }: { plan: ActionPlan; canDecide: boolean }) => {
  const approve = usePlanDecision("approve");
  const reject = usePlanDecision("reject");
  const lastIsPermanent = plan.steps[plan.steps.length - 1]?.irreversible;

  return (
    <article className="relative overflow-hidden rounded-lg border border-line bg-sheet" aria-labelledby={`plan-${plan.id}`}>
      <span className="absolute inset-y-0 left-0 w-1 bg-waiting" aria-hidden />
      <div className="px-6 py-5 sm:px-7">
        <p className="text-sm text-ink-soft">
          <span className="font-semibold text-ink">{plan.agentName}</span> sent a plan {timeAgo(plan.createdAt)}, for {plan.onBehalfOf}
        </p>
        <h2 id={`plan-${plan.id}`} className="mt-2 font-serif text-xl leading-snug text-ink sm:text-2xl">
          {plan.title}
        </h2>
        {plan.reason && (
          <p className="mt-3 border-l-2 border-line pl-3 text-ink-soft">
            <span className="sr-only">Agent's reason: </span>“{plan.reason}”
          </p>
        )}

        <ol className="mt-4 divide-y divide-line rounded-md border border-line">
          {plan.steps.map((step, index) => (
            <li key={step.id} className="flex gap-3 px-4 py-3">
              <span className="flex h-6 w-6 shrink-0 items-center justify-center rounded-full bg-brand-tint text-sm font-semibold text-brand">{index + 1}</span>
              <div className="min-w-0">
                <p>{step.summary}</p>
                {step.decision === "require_approval" && <p className="mt-0.5 text-sm text-waiting">{step.decisionReasons.join(" ")}</p>}
              </div>
            </li>
          ))}
        </ol>

        <p className="mt-3 flex items-start gap-2 text-sm text-ink-soft">
          <RotateCcw className="mt-0.5 h-4 w-4 shrink-0" aria-hidden />
          The steps run in this order. If one fails, the steps before it are put back.
        </p>
        {lastIsPermanent && (
          <p className="mt-2 flex items-start gap-2 text-sm font-medium text-refused">
            <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0" aria-hidden />
            Step {plan.steps.length} cannot be undone. It runs last, only when everything before it worked.
          </p>
        )}
        {plan.expiresAt && (
          <p className="mt-3 text-sm text-ink-soft">
            Expires {timeUntil(plan.expiresAt)}. After that it can no longer be approved, and the agent will need to ask again.
          </p>
        )}

        <DecideButtons
          id={plan.id}
          canDecide={canDecide}
          approveLabel={`Approve all ${plan.steps.length} steps`}
          approving={approve.isPending}
          rejecting={reject.isPending}
          onApprove={() => approve.mutate({ id: plan.id })}
          onReject={(note) => reject.mutate({ id: plan.id, note })}
        />
      </div>
    </article>
  );
};
