import { formatDateTime } from "utils/helper_functions/format";
import { Decision, RuleTestResult } from "utils/types";

const OUTCOME_ROWS: { decision: Decision; label: string; tone: string }[] = [
  { decision: "allow", label: "Agent does it alone", tone: "text-done" },
  { decision: "require_approval", label: "Waits for a person", tone: "text-waiting" },
  { decision: "deny", label: "Blocked", tone: "text-refused" },
];

const labelFor = (decision: Decision) => OUTCOME_ROWS.find((row) => row.decision === decision)!.label.toLowerCase();

const requests = (count: number) => `${count} ${count === 1 ? "request" : "requests"}`;

// One sentence a non-technical person can act on.
function headline({ checked, matched, changed, days }: RuleTestResult) {
  if (checked === 0) return `No agent asked for this in the last ${days} days, so there is nothing to test the rule on yet.`;
  if (changed > 0) return `This rule would change ${changed} of the last ${requests(checked)}.`;
  if (matched > 0) return `This rule applies to ${matched} of the last ${requests(checked)}, but the answers stay the same. Another rule already gives the same answer or a stricter one.`;
  return `This rule does not apply to any of the last ${requests(checked)}.`;
}

// What "Test this rule" found: past requests, decided with and without the rule.
export const RuleTestPanel = ({ result, actionLabel }: { result: RuleTestResult; actionLabel: string }) => (
  <section className="rounded-md border border-brand/30 bg-brand-tint/40 px-4 py-4 text-sm" role="status" aria-label="Test result">
    <p className="text-base font-semibold">{headline(result)}</p>
    <p className="mt-1 text-ink-soft">
      Tested on “{actionLabel}”, last {result.days} days{result.limited ? ", newest 1,000 requests" : ""}. Nothing was saved or run.
    </p>

    {result.checked > 0 && (
      <table className="mt-3 w-full max-w-md text-left">
        <thead className="text-ink-soft">
          <tr>
            <th scope="col" className="py-1 pr-3 font-medium">Answer</th>
            <th scope="col" className="py-1 pr-3 text-right font-medium">Rules now</th>
            <th scope="col" className="py-1 text-right font-medium">With this rule</th>
          </tr>
        </thead>
        <tbody>
          {OUTCOME_ROWS.map(({ decision, label, tone }) => (
            <tr key={decision} className="border-t border-line">
              <th scope="row" className={`py-1.5 pr-3 font-medium ${tone}`}>{label}</th>
              <td className="py-1.5 pr-3 text-right">{result.outcomes.before[decision]}</td>
              <td className="py-1.5 text-right font-semibold">{result.outcomes.after[decision]}</td>
            </tr>
          ))}
        </tbody>
      </table>
    )}

    {result.examples.length > 0 && (
      <>
        <p className="mt-4 font-semibold">{result.changed > result.examples.length ? `Newest ${result.examples.length} that would change` : "What would change"}</p>
        <ul className="mt-1 divide-y divide-line">
          {result.examples.map((example) => (
            <li key={example.id} className="py-2">
              <p>{example.summary}</p>
              <p className="text-xs text-ink-soft">
                {formatDateTime(example.createdAt)}. Now: {labelFor(example.before)}. With this rule: {labelFor(example.after)}.
              </p>
            </li>
          ))}
        </ul>
      </>
    )}
  </section>
);
