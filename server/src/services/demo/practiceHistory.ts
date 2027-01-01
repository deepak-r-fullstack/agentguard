import { Types } from "mongoose";
import { Agent } from "../../models/agent.model";
import { ActionRecord } from "../../models/actionRecord.model";
import { Booking, Customer } from "../../models/demo.model";
import { User } from "../../models/user.model";
import { daysBetween, formatMoney } from "../../utils/format";
import { getActionDefinition } from "../actions/actionRegistry";
import { SYSTEM_ACTOR, startAuditChain } from "../audit/audit.service";
import { evaluatePolicies } from "../policy/policyEngine";
import { getEnabledRules } from "../policy/policy.service";

// ---------------------------------------------------------------------------
// A week of sample history for a visitor's own practice company, so Activity, the Audit log and "Test this rule" have
// something to show on the first visit. It stays consistent: the decisions come from the real policy engine and the
// seeded rules, each booking matches what happened to it, and the finished actions can really be undone.
// ---------------------------------------------------------------------------

const MINUTE_MS = 60 * 1000;
const DAY_MS = 24 * 60 * MINUTE_MS;
const AGENT_NAME = "Support Copilot";

interface PastAction {
  daysAgo: number;
  code: string;
  title: string;
  customerCode: string;
  amount: number;
  percent?: number; // a discount; without it, a cancellation
  reason: string;
  rejected?: boolean; // for one that waited: the manager said no
}

const PAST_ACTIONS: PastAction[] = [
  { daysAgo: 6, code: "BK-1101", title: "Pondicherry weekend", customerCode: "CU-101", amount: 2400, reason: "Customer's plans changed" },
  { daysAgo: 6, code: "BK-1102", title: "Munnar tea trail", customerCode: "CU-103", amount: 8000, percent: 10, reason: "Returning customer" },
  { daysAgo: 5, code: "BK-1103", title: "Udaipur lake stay", customerCode: "CU-105", amount: 9200, reason: "Customer is unwell" },
  { daysAgo: 5, code: "BK-1104", title: "Wayanad treehouse", customerCode: "CU-102", amount: 3800, reason: "Booked twice by mistake" },
  { daysAgo: 4, code: "BK-1105", title: "Jaipur city tour", customerCode: "CU-106", amount: 6000, percent: 20, reason: "Customer asked for a better price" },
  { daysAgo: 4, code: "BK-1106", title: "Gokarna beach camp", customerCode: "CU-104", amount: 4600, reason: "Customer's plans changed" },
  { daysAgo: 3, code: "BK-1107", title: "Leh bike tour", customerCode: "CU-105", amount: 12500, reason: "Customer wants other dates", rejected: true },
  { daysAgo: 3, code: "BK-1108", title: "Alleppey day cruise", customerCode: "CU-101", amount: 5200, percent: 40, reason: "Customer complained" },
  { daysAgo: 2, code: "BK-1109", title: "Hyderabad food walk", customerCode: "CU-103", amount: 1200, reason: "Customer's plans changed" },
  { daysAgo: 2, code: "BK-1110", title: "Kodaikanal cottage", customerCode: "CU-106", amount: 7000, percent: 5, reason: "Festival offer" },
  { daysAgo: 1, code: "BK-1111", title: "Varkala cliff stay", customerCode: "CU-102", amount: 4900, reason: "Customer asked in chat" },
  { daysAgo: 1, code: "BK-1112", title: "Mahabalipuram day trip", customerCode: "CU-104", amount: 3100, reason: "Customer asked in chat" },
];

/** Needs the company's users, agents, customers and rules to exist, and its history to be empty. */
export async function seedPracticeHistory(workspaceId: Types.ObjectId) {
  const [customers, agent, manager, rules] = await Promise.all([
    Customer.find({ workspaceId }).lean(),
    Agent.findOne({ workspaceId, name: AGENT_NAME }).lean(),
    User.findOne({ workspaceId, role: "manager" }).sort({ _id: 1 }).lean(),
    getEnabledRules(workspaceId),
  ]);
  if (!agent || !manager) return;
  const customerByCode = new Map(customers.map((customer) => [customer.code, customer]));
  const agentActor = { type: "agent" as const, id: String(agent._id), name: agent.name };
  const managerActor = { type: "user" as const, id: String(manager._id), name: manager.name };

  const bookings: Record<string, unknown>[] = [];
  const records: Record<string, unknown>[] = [];
  const events: Parameters<typeof startAuditChain>[0] = [];

  PAST_ACTIONS.forEach((past, index) => {
    const customer = customerByCode.get(past.customerCode)!;
    const actionId = new Types.ObjectId();
    const bookingId = new Types.ObjectId();
    // Always on an earlier UTC day, so it never counts towards today's daily limits.
    const askedAt = new Date(Date.now() - past.daysAgo * DAY_MS - (PAST_ACTIONS.length - index) * 11 * MINUTE_MS);
    const startsAt = new Date(Date.now() + (15 + index) * DAY_MS);

    const isDiscount = past.percent !== undefined;
    const definition = getActionDefinition(isDiscount ? "booking.applyDiscount" : "booking.cancel");
    const discountAmount = Math.round((past.amount * (past.percent || 0)) / 100);
    const params = isDiscount ? { bookingCode: past.code, percent: past.percent } : { bookingCode: past.code };
    const facts = isDiscount
      ? { amount: past.amount, percent: past.percent, discountAmount, customerCode: customer.code }
      : { amount: past.amount, daysUntilStart: daysBetween(askedAt, startsAt), customerCode: customer.code };
    const summary = isDiscount
      ? `Give ${customer.name} a ${past.percent}% discount (${formatMoney(discountAmount)}) on booking ${past.code}`
      : `Cancel booking ${past.code} (${past.title}) for ${customer.name} and refund ${formatMoney(past.amount)}`;
    const onBehalfOf = "Ravi (support team)";

    const { decision, reasons, matchedRuleIds } = evaluatePolicies(rules, {
      action: definition.key,
      irreversible: definition.irreversible,
      context: { params, facts, agentName: agent.name, onBehalfOf },
    });
    const waited = decision === "require_approval";
    const decidedAt = new Date(askedAt.getTime() + (waited ? 5 * MINUTE_MS : 1000));
    const status = decision === "deny" ? "denied" : waited && past.rejected ? "rejected" : "done";
    const done = status === "done";

    bookings.push({
      _id: bookingId,
      workspaceId,
      code: past.code,
      customerId: customer._id,
      title: past.title,
      startsAt,
      amount: done && isDiscount ? past.amount - discountAmount : past.amount,
      discountPercent: done && isDiscount ? past.percent : 0,
      status: done && !isDiscount ? "cancelled" : "confirmed",
      refundAmount: done && !isDiscount ? past.amount : 0,
    });
    records.push({
      _id: actionId,
      workspaceId,
      agentId: agent._id,
      agentName: agent.name,
      onBehalfOf,
      action: definition.key,
      params,
      facts,
      summary,
      reason: past.reason,
      decision,
      decisionReasons: reasons,
      matchedPolicyIds: matchedRuleIds,
      irreversible: definition.irreversible,
      status,
      idempotencyKey: `practice-history-${past.code}`,
      createdAt: askedAt,
      updatedAt: decidedAt,
      decidedAt,
      approvedBy: done && waited ? manager.name : "",
      rejectedBy: status === "rejected" ? manager.name : "",
      ...(done
        ? {
            executedAt: decidedAt,
            beforeSnapshot: isDiscount
              ? { bookingId: String(bookingId), amount: past.amount, discountPercent: 0, newAmount: past.amount - discountAmount }
              : { bookingId: String(bookingId), status: "confirmed", refundAmount: 0 },
            result: isDiscount
              ? { bookingCode: past.code, newAmount: past.amount - discountAmount, discountPercent: past.percent }
              : { bookingCode: past.code, status: "cancelled", refundAmount: past.amount },
          }
        : {}),
    });

    const base = { workspaceId, actionId, onBehalfOf };
    const because = reasons.join(" ");
    events.push({ ...base, type: "action_requested", actor: agentActor, summary: `Asked to: ${summary}`, createdAt: askedAt });
    if (decision === "deny") events.push({ ...base, type: "action_denied", actor: SYSTEM_ACTOR, summary: `Refused: ${because}`, createdAt: decidedAt });
    if (waited) events.push({ ...base, type: "approval_requested", actor: SYSTEM_ACTOR, summary: `Waiting for approval: ${because}`, createdAt: askedAt });
    if (status === "rejected") events.push({ ...base, type: "action_rejected", actor: managerActor, summary: `Rejected: ${summary}`, createdAt: decidedAt });
    if (done && waited) events.push({ ...base, type: "action_approved", actor: managerActor, summary: `Approved: ${summary}`, createdAt: decidedAt });
    if (done) events.push({ ...base, type: "action_executed", actor: waited ? managerActor : SYSTEM_ACTOR, summary: `Done: ${summary}`, createdAt: decidedAt });
  });

  await Promise.all([Booking.insertMany(bookings), ActionRecord.insertMany(records, { timestamps: false } as object), startAuditChain(events)]);
}
