import { Types } from "mongoose";
import { ActionRecord, ActionRecordDoc } from "../../models/actionRecord.model";
import { Policy } from "../../models/policy.model";
import { ActionStatus, Decision } from "../../constants";
import { NotFoundError } from "../../helpers/errors";
import { actionRegistry } from "../actions/actionRegistry";
import { getWorkspaceCurrency } from "../actions/money.service";
import { utcDay } from "./dailyLimit.service";
import { evaluatePolicies, getValueAtPath, PolicyRule } from "./policyEngine";
import { getEnabledRules } from "./policy.service";
import { PolicyInput } from "./policySchemas";

// ---------------------------------------------------------------------------
// "Test this rule": what would change if this rule were saved? It takes the company's past requests and runs the
// SAME policy engine on them twice: with today's rules, and with today's rules plus the new one. The difference
// is the answer. It only reads; nothing is saved, run or reserved.
//
// It is an estimate in one way: it uses the facts as they were when each request was made, and it cannot know what
// an agent would have done next if it had been stopped.
// ---------------------------------------------------------------------------

const DRAFT_RULE_ID = "draft";
const MAX_REQUESTS = 1000;
const MAX_EXAMPLES = 10;
// These gave their daily-limit room back (see dailyLimit.service), so they do not count towards a day's total.
const GAVE_ROOM_BACK: ActionStatus[] = ["rejected", "expired", "failed", "undone", "skipped"];

export type PastRequest = Pick<
  ActionRecordDoc,
  "_id" | "action" | "agentId" | "agentName" | "onBehalfOf" | "params" | "facts" | "summary" | "status" | "createdAt"
>;

export interface RuleTestChange {
  id: string;
  summary: string;
  agentName: string;
  createdAt: Date;
  before: Decision;
  after: Decision;
}

export interface RuleTestResult {
  days: number;
  checked: number; // past requests the rule could apply to
  limited: boolean; // true when there were more than we looked at
  matched: number; // how many the rule itself applies to
  changed: number; // how many would get a different answer
  outcomes: { before: Record<Decision, number>; after: Record<Decision, number> };
  examples: RuleTestChange[];
}

const noOutcomes = (): Record<Decision, number> => ({ allow: 0, require_approval: 0, deny: 0 });

// Replays the requests, oldest first, and keeps each day's totals the way the real daily limits do.
function replay(requests: PastRequest[], rules: PolicyRule[], currency: string) {
  const totals = new Map<string, number>();
  return requests.map((request) => {
    const definition = actionRegistry[request.action];
    const context = { params: request.params, facts: request.facts, agentName: request.agentName, onBehalfOf: request.onBehalfOf };
    const limitRules = rules.filter((rule) => rule.enabled && rule.dailyLimit && rule.action === request.action);
    const keyOf = (rule: PolicyRule) =>
      [rule.id, utcDay(request.createdAt), rule.dailyLimit!.scope === "agent" ? String(request.agentId) : ""].join("|");
    const input = {
      action: request.action,
      context,
      usageByRuleId: Object.fromEntries(limitRules.map((rule) => [rule.id, totals.get(keyOf(rule)) || 0])),
      money: { currency, fields: definition.moneyFields.facts.map((field) => `facts.${field}`) },
    };
    const { decision } = evaluatePolicies(rules, {
      ...input,
      irreversible: definition.irreversible,
      requiresApproval: definition.requiresApproval,
    });
    // Does the tested rule itself apply, even when a stricter rule decides? Asked alone, so no other rule hides it.
    const draft = rules.find((rule) => rule.id === DRAFT_RULE_ID);
    const matched = Boolean(draft) && evaluatePolicies([draft!], { ...input, irreversible: false }).matchedRuleIds.length > 0;

    if (decision !== "deny" && !GAVE_ROOM_BACK.includes(request.status)) {
      for (const rule of limitRules) {
        const amount = getValueAtPath(context, rule.dailyLimit!.sumField);
        if (typeof amount === "number" && amount > 0) totals.set(keyOf(rule), (totals.get(keyOf(rule)) || 0) + amount);
      }
    }
    return { decision, matched };
  });
}

/** The comparison itself: no database, so it can be tested on its own. `requests` must be oldest first. */
export function compareRules(requests: PastRequest[], currentRules: PolicyRule[], draft: PolicyRule, replacesId?: string, currency = "INR") {
  const before = replay(requests, currentRules, currency);
  const after = replay(requests, [...currentRules.filter((rule) => rule.id !== replacesId), draft], currency);

  const outcomes = { before: noOutcomes(), after: noOutcomes() };
  const changes: RuleTestChange[] = [];
  requests.forEach((request, index) => {
    outcomes.before[before[index].decision] += 1;
    outcomes.after[after[index].decision] += 1;
    if (before[index].decision === after[index].decision) return;
    changes.push({
      id: String(request._id),
      summary: request.summary,
      agentName: request.agentName,
      createdAt: request.createdAt,
      before: before[index].decision,
      after: after[index].decision,
    });
  });
  return {
    checked: requests.length,
    matched: after.filter((item) => item.matched).length,
    changed: changes.length,
    outcomes,
    examples: changes.reverse().slice(0, MAX_EXAMPLES), // newest first
  };
}

export async function testRule(workspaceId: Types.ObjectId, policy: PolicyInput, options: { policyId?: string; days: number }): Promise<RuleTestResult> {
  const currentRules = await getEnabledRules(workspaceId);
  if (options.policyId && !(await Policy.exists({ _id: options.policyId, workspaceId }))) throw new NotFoundError("That rule was not found.");

  // Whole UTC days, like the daily limits, so the first day's total is complete.
  const since = new Date(`${utcDay(new Date(Date.now() - options.days * 86400000))}T00:00:00.000Z`);
  const records = await ActionRecord.find({
    workspaceId,
    createdAt: { $gte: since },
    action: policy.action === "*" ? { $in: Object.keys(actionRegistry) } : policy.action,
  })
    .sort({ createdAt: -1, _id: -1 })
    .limit(MAX_REQUESTS + 1)
    .select("action agentId agentName onBehalfOf params facts summary status createdAt")
    .lean<PastRequest[]>();

  // A rule that is turned off is tested as if it were on; that is the question being asked.
  const draft: PolicyRule = { ...policy, id: DRAFT_RULE_ID, enabled: true };
  const requests = records.slice(0, MAX_REQUESTS).reverse();
  return {
    days: options.days,
    limited: records.length > MAX_REQUESTS,
    ...compareRules(requests, currentRules, draft, options.policyId, await getWorkspaceCurrency(workspaceId)),
  };
}
