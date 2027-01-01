import { useState } from "react";
import { Link } from "react-router-dom";
import { RotateCcw } from "lucide-react";
import { DisplayButton, DisplayStatusBadge } from "components/display_components";
import { usePlanDecision, usePlanDetail } from "utils/hooks/useAgentGuardQueries";
import { useAuthStore } from "utils/store/authStore";

// The plan an action belongs to: all its steps, what happened, and one Undo for the whole of it.
export const PlanPanel = ({ planId, currentStepId }: { planId: string; currentStepId: string }) => {
  const role = useAuthStore((state) => state.user?.role);
  const { data: plan } = usePlanDetail(planId);
  const undo = usePlanDecision("undo");
  const [confirming, setConfirming] = useState(false);
  if (!plan) return null;

  const mayDecide = role === "admin" || role === "manager";
  const sentForGood = plan.steps.some((step) => step.status === "done" && step.irreversible);

  return (
    <section className="mt-4 rounded-md border border-line px-4 py-4" aria-label="The whole plan">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h3 className="font-semibold">{plan.title}</h3>
        <DisplayStatusBadge status={plan.status} />
      </div>
      <p className="mt-1 text-sm text-ink-soft">This action is one step of a plan. The steps are decided and undone together.</p>

      <ol className="mt-3 divide-y divide-line border-y border-line">
        {plan.steps.map((step, index) => (
          <li key={step.id} className="flex items-start justify-between gap-3 py-2.5 text-sm">
            <span className={step.id === currentStepId ? "font-semibold" : ""}>
              {index + 1}. {step.summary}
            </span>
            <DisplayStatusBadge status={step.status} />
          </li>
        ))}
      </ol>

      {plan.status === "rolled_back" && <p className="mt-3 text-sm text-undone">{plan.errorMessage} AgentGuard put the steps before it back by itself.</p>}
      {plan.status === "needs_attention" && <p className="mt-3 text-sm text-refused">{plan.errorMessage} Please check the booking.</p>}
      {plan.status === "pending_approval" && (
        <Link to="/approvals" className="mt-3 inline-block text-sm font-semibold text-brand underline">
          Open Approvals to decide
        </Link>
      )}

      {plan.canUndo && !mayDecide && <p className="mt-3 text-sm text-ink-soft">A manager or admin can undo this plan.</p>}
      {plan.canUndo && mayDecide && (
        <div className="mt-3">
          {sentForGood && <p className="mb-2 text-sm text-ink-soft">A step that is permanent, like a sent email, stays. Everything else goes back.</p>}
          {confirming ? (
            <div className="flex flex-wrap gap-2">
              <DisplayButton variant="primary" loading={undo.isPending} onClick={() => undo.mutate({ id: plan.id }, { onSettled: () => setConfirming(false) })}>
                Yes, undo the plan
              </DisplayButton>
              <DisplayButton variant="ghost" disabled={undo.isPending} onClick={() => setConfirming(false)}>
                Keep it
              </DisplayButton>
            </div>
          ) : (
            <DisplayButton icon={<RotateCcw className="h-4 w-4" aria-hidden />} onClick={() => setConfirming(true)}>
              Undo the whole plan
            </DisplayButton>
          )}
        </div>
      )}
    </section>
  );
};
