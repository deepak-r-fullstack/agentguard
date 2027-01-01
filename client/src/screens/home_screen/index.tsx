import { ReactNode } from "react";
import { Link } from "react-router-dom";
import { ArrowRight, Ban, Inbox, PauseCircle, RotateCcw } from "lucide-react";
import { DisplayError, DisplayLoading, DisplayPageHeader } from "components/display_components";
import { useHomeSummary } from "utils/hooks/useAgentGuardQueries";
import { formatDateTime, timeUntil } from "utils/helper_functions/format";
import { getErrorMessage } from "utils/services/api_services/apiClient";
import { useAuthStore } from "utils/store/authStore";
import { AgentAction } from "utils/types";

const TONE = {
  waiting: "bg-waiting-tint text-waiting",
  refused: "bg-refused-tint text-refused",
  undone: "bg-undone-tint text-undone",
};

interface HomeItem {
  id: string;
  text: string;
  note: ReactNode;
  to: string;
}

const fromAction = (note: (item: AgentAction) => ReactNode) => (item: AgentAction): HomeItem => ({
  id: item.id,
  text: item.summary,
  note: note(item),
  to: `/activity?action=${item.id}`,
});

const expiryNote = (item: { agentName: string; expiresAt?: string }) => `${item.agentName}${item.expiresAt ? `, expires ${timeUntil(item.expiresAt)}` : ""}`;

interface HomeCardProps {
  title: string;
  count: number;
  icon: typeof Inbox;
  tone: keyof typeof TONE;
  items: HomeItem[];
  empty: string;
  link: { to: string; label: string };
}

// One question per card: how many, the first few, and where to go.
const HomeCard = ({ title, count, icon: Icon, tone, items, empty, link }: HomeCardProps) => (
  <section className="flex flex-col rounded-lg border border-line bg-sheet p-5" aria-label={title}>
    <div className="flex items-center gap-3">
      <span className={`flex h-10 w-10 shrink-0 items-center justify-center rounded-full ${TONE[tone]}`}>
        <Icon className="h-5 w-5" aria-hidden />
      </span>
      <div>
        <p className="text-2xl font-semibold leading-none">{count}</p>
        <h2 className="mt-1 text-sm font-medium text-ink-soft">{title}</h2>
      </div>
    </div>
    {items.length === 0 ? (
      <p className="mt-4 flex-1 text-sm text-ink-soft">{empty}</p>
    ) : (
      <ul className="mt-4 flex-1 divide-y divide-line border-t border-line">
        {items.map((item) => (
          <li key={item.id}>
            <Link to={item.to} className="block py-3 text-sm hover:text-brand">
              {item.text}
              <span className="mt-0.5 block text-xs text-ink-faint">{item.note}</span>
            </Link>
          </li>
        ))}
      </ul>
    )}
    <Link to={link.to} className="mt-4 inline-flex items-center gap-1 text-sm font-semibold text-brand hover:underline">
      {link.label} <ArrowRight className="h-4 w-4" aria-hidden />
    </Link>
  </section>
);

export const HomeScreen = () => {
  const user = useAuthStore((state) => state.user);
  const { data, isLoading, error, refetch } = useHomeSummary();
  const canDecide = user?.role === "admin" || user?.role === "manager";
  const waiting = data?.waiting.count || 0;

  return (
    <>
      <DisplayPageHeader
        title={`Hello, ${user?.name.split(" ")[0] || "there"}`}
        description={
          !data
            ? "Here is what your AI agents are doing."
            : waiting === 0
              ? "Nothing is waiting for a decision right now."
              : `${waiting} ${waiting === 1 ? "request is" : "requests are"} waiting for ${canDecide ? "your decision" : "a manager's decision"}.`
        }
      />
      {isLoading && <DisplayLoading label="Loading your overview" />}
      {error && <DisplayError message={getErrorMessage(error)} onRetry={() => refetch()} />}

      {data && data.pausedAgents.length > 0 && (
        <p className="mb-4 flex items-center gap-2 rounded-lg border border-refused/30 bg-refused-tint px-4 py-3 text-sm text-refused">
          <PauseCircle className="h-5 w-5 shrink-0" aria-hidden />
          <span>
            Paused: <strong>{data.pausedAgents.join(", ")}</strong>. Nothing they ask for will run.{" "}
            {user?.role === "admin" && (
              <Link to="/agents" className="font-semibold underline">
                Open Agents
              </Link>
            )}
          </span>
        </p>
      )}

      {data && (
        <div className="grid gap-4 lg:grid-cols-3">
          <HomeCard
            title="Waiting for a decision"
            count={data.waiting.count}
            icon={Inbox}
            tone="waiting"
            items={[
              ...data.waiting.plans.map((plan) => ({ id: plan.id, text: `${plan.title} (${plan.steps} steps)`, note: expiryNote(plan), to: "/approvals" })),
              ...data.waiting.items.map(fromAction(expiryNote)),
            ].slice(0, 3)}
            empty="When an agent asks to do something risky, it appears here."
            link={{ to: "/approvals", label: canDecide ? "Approve or reject" : "See requests" }}
          />
          <HomeCard
            title="Blocked today"
            count={data.blockedToday.count}
            icon={Ban}
            tone="refused"
            items={data.blockedToday.items.map(fromAction((item) => item.decisionReasons[0] || "Blocked by a rule"))}
            empty="Your rules have not blocked anything today."
            link={{ to: "/activity?show=denied", label: "See everything blocked" }}
          />
          <HomeCard
            title={`Done in the last ${data.undoable.days} days, can be undone`}
            count={data.undoable.count}
            icon={RotateCcw}
            tone="undone"
            items={data.undoable.items.map(fromAction((item) => `${item.agentName}, ${formatDateTime(item.createdAt)}`))}
            empty="Finished actions that can be put back appear here."
            link={{ to: "/activity?show=done", label: canDecide ? "Undo one or several" : "See finished actions" }}
          />
        </div>
      )}

      {canDecide && user?.practiceCopy && (
        <section className="mt-6 flex flex-col gap-4 rounded-lg border border-brand/30 bg-brand-tint/50 p-5 sm:flex-row sm:items-center sm:justify-between">
          <div>
            <h2 className="font-semibold">New here? Take the guided demo</h2>
            <p className="mt-1 text-sm text-ink-soft">Follow one booking: an AI agent asks to cancel it, you approve, and then you undo it.</p>
          </div>
          <div className="flex flex-wrap items-center gap-4">
            <Link to="/walkthrough" className="rounded-md bg-brand px-3.5 py-1.5 text-sm font-medium text-white hover:bg-brand-dark">
              Start the guided demo
            </Link>
            <Link to="/playground" className="text-sm font-semibold text-brand hover:underline">
              Or try an agent yourself
            </Link>
          </div>
        </section>
      )}
    </>
  );
};
