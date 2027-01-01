import { FormEvent, useState } from "react";
import { FlaskConical } from "lucide-react";
import { DisplayButton } from "components/display_components";
import { useSavePolicy, useTestPolicy } from "utils/hooks/useAgentGuardQueries";
import { formatMoney } from "utils/helper_functions/format";
import { CatalogAction, Policy, PolicyInput } from "utils/types";
import { RuleTestPanel } from "./RuleTestPanel";

type Unit = "money" | "percent" | "days";

interface ReadyMadeRule {
  id: string;
  before: string; // the sentence up to the number, and after it
  after: string;
  unit: Unit;
  build: (value: number) => Pick<PolicyInput, "action" | "effect" | "conditions" | "dailyLimit">;
}

// The rules most companies start with. Only the number is missing.
const READY_MADE_RULES: ReadyMadeRule[] = [
  {
    id: "refund-approval",
    before: "Refunds above",
    after: "need a manager",
    unit: "money",
    build: (value) => ({ action: "booking.cancel", effect: "require_approval", conditions: [{ field: "facts.amount", op: "gt", value }], dailyLimit: null }),
  },
  {
    id: "refund-alone",
    before: "Agents can refund up to",
    after: "on their own",
    unit: "money",
    build: (value) => ({ action: "booking.cancel", effect: "allow", conditions: [{ field: "facts.amount", op: "lte", value }], dailyLimit: null }),
  },
  {
    id: "refund-daily",
    before: "No agent may refund more than",
    after: "in one day",
    unit: "money",
    build: (value) => ({ action: "booking.cancel", effect: "deny", conditions: [], dailyLimit: { scope: "agent", sumField: "facts.amount", max: value } }),
  },
  {
    id: "late-cancel",
    before: "Cancelling less than",
    after: "before the trip needs a manager",
    unit: "days",
    build: (value) => ({ action: "booking.cancel", effect: "require_approval", conditions: [{ field: "facts.daysUntilStart", op: "lt", value }], dailyLimit: null }),
  },
  {
    id: "discount-approval",
    before: "Discounts above",
    after: "need a manager",
    unit: "percent",
    build: (value) => ({ action: "booking.applyDiscount", effect: "require_approval", conditions: [{ field: "facts.percent", op: "gt", value }], dailyLimit: null }),
  },
  {
    id: "discount-never",
    before: "Discounts above",
    after: "are never allowed",
    unit: "percent",
    build: (value) => ({ action: "booking.applyDiscount", effect: "deny", conditions: [{ field: "facts.percent", op: "gt", value }], dailyLimit: null }),
  },
];

const LARGEST: Record<Unit, number> = { money: 100_000_000, percent: 99, days: 365 };

const asText = (value: number, unit: Unit) => (unit === "money" ? formatMoney(value) : unit === "percent" ? `${value}%` : `${value} ${value === 1 ? "day" : "days"}`);

// The same kind of rule, whatever its number is.
const shapeOf = ({ action, effect, conditions, dailyLimit }: Pick<PolicyInput, "action" | "effect" | "conditions" | "dailyLimit">) =>
  JSON.stringify([action, effect, conditions.map(({ field, op }) => [field, op]), dailyLimit ? [dailyLimit.scope, dailyLimit.sumField] : null]);

const numberOf = ({ conditions, dailyLimit }: Pick<PolicyInput, "conditions" | "dailyLimit">) => Number(dailyLimit ? dailyLimit.max : conditions[0].value);

interface RuleLineProps {
  rule: ReadyMadeRule;
  actionLabel: string;
  similar?: Policy; // the company's own rule of this kind, if it has one
}

const RuleLine = ({ rule, actionLabel, similar }: RuleLineProps) => {
  const save = useSavePolicy();
  const test = useTestPolicy();
  const [typed, setTyped] = useState("");

  const value = Number(typed);
  const valid = typed !== "" && Number.isInteger(value) && value >= 1 && value <= LARGEST[rule.unit];
  const sentence = `${rule.before} ${asText(value, rule.unit)} ${rule.after}`;
  // A name the company chose stays, unless it has the old number in it.
  const name = similar && !/\d/.test(similar.name) ? similar.name : sentence;
  const policy: PolicyInput = { ...rule.build(value), name, sourceText: `${sentence}.`, enabled: true };
  const testIsCurrent = JSON.stringify(test.variables?.policy) === JSON.stringify(policy);

  const submit = (event: FormEvent) => {
    event.preventDefault();
    if (!valid) return;
    save.mutate(
      { id: similar?.id, policy },
      {
        onSuccess: () => {
          setTyped("");
          test.reset();
        },
      }
    );
  };

  return (
    <li className="px-5 py-4">
      <form onSubmit={submit} className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
        <p className="leading-10">
          {rule.before} {rule.unit === "money" && "₹"}
          <input
            className={`field-input mx-1 inline-block ${rule.unit === "money" ? "w-28" : "w-20"}`}
            type="number"
            inputMode="numeric"
            min={1}
            max={LARGEST[rule.unit]}
            step={1}
            required
            aria-label={`${rule.before} how ${rule.unit === "days" ? "many days" : "much"} ${rule.after}`}
            value={typed}
            onChange={(event) => setTyped(event.target.value)}
          />
          {rule.unit === "percent" ? "% " : rule.unit === "days" ? " days " : " "}
          {rule.after}
        </p>
        <div className="flex shrink-0 gap-2">
          <DisplayButton icon={<FlaskConical className="h-4 w-4" aria-hidden />} loading={test.isPending} disabled={!valid || save.isPending} onClick={() => test.mutate({ policy, policyId: similar?.id })}>
            Test
          </DisplayButton>
          <DisplayButton type="submit" variant="primary" loading={save.isPending} disabled={!valid}>
            {similar ? "Change rule" : "Add rule"}
          </DisplayButton>
        </div>
      </form>
      {similar && (
        <p className="mt-1 text-sm text-ink-soft">
          You already have this rule with {asText(numberOf(similar), rule.unit)}
          {similar.enabled ? ". A new number changes that rule." : ", but it is turned off. A new number changes that rule and turns it on."}
        </p>
      )}
      {test.data && testIsCurrent && (
        <div className="mt-3">
          <RuleTestPanel result={test.data.data} actionLabel={actionLabel} />
        </div>
      )}
    </li>
  );
};

interface ReadyMadeRulesProps {
  catalog: CatalogAction[];
  policies: Policy[];
}

export const ReadyMadeRules = ({ catalog, policies }: ReadyMadeRulesProps) => (
  <section className="mb-8 rounded-lg border border-line bg-sheet">
    <div className="px-5 pt-5">
      <h2 className="text-base font-semibold">Ready-made rules</h2>
      <p className="mt-1 text-sm text-ink-soft">
        Fill in the number, and the rule is ready. Press Test first to see what it would have changed in the last 7 days. If two rules disagree, the stricter one wins.
      </p>
    </div>
    <ul className="mt-2 divide-y divide-line">
      {READY_MADE_RULES.map((rule) => {
        const shape = rule.build(1);
        const action = catalog.find((item) => item.key === shape.action);
        if (!action) return null;
        return <RuleLine key={rule.id} rule={rule} actionLabel={action.label} similar={policies.find((policy) => shapeOf(policy) === shapeOf(shape))} />;
      })}
    </ul>
  </section>
);
