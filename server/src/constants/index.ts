// Shared constant lists. Kept as `as const` tuples so the same list drives
// TypeScript types, Mongoose enums and zod validation.

export const USER_ROLES = ["admin", "manager", "auditor"] as const;
export type UserRole = (typeof USER_ROLES)[number];

// What the policy engine decides for one requested action.
export const DECISIONS = ["allow", "require_approval", "deny"] as const;
export type Decision = (typeof DECISIONS)[number];

// Lifecycle of one agent action.
//   pending_approval -> executing -> done -> undoing -> undone
//                    -> rejected       \-> failed
//                    -> expired (nobody decided in time)
//   denied (never executed)
// A step of a plan (see plan.service) starts as "planned" instead, and is "skipped" when the plan stops before it:
//   planned -> executing -> done ... | planned -> skipped / rejected / expired
export const ACTION_STATUSES = [
  "pending_approval",
  "denied",
  "rejected",
  "expired",
  "executing",
  "done",
  "failed",
  "undoing",
  "undone",
  "planned",
  "skipped",
] as const;
export type ActionStatus = (typeof ACTION_STATUSES)[number];

// Statuses that count towards daily limits. A pending request counts too,
// otherwise an agent could queue many requests before any is approved.
export const STATUSES_COUNTING_TOWARDS_LIMITS: ActionStatus[] = [
  "pending_approval",
  "planned",
  "executing",
  "done",
  "undoing",
];

// Lifecycle of a plan: several actions, one decision.
//   pending_approval -> executing -> done -> undoing -> undone
//                    -> rejected       \-> rolled_back (a step failed; the steps before it were put back)
//                    -> expired        \-> needs_attention (something could not be put back; a person has to look)
//   denied (never executed)
export const PLAN_STATUSES = [
  "pending_approval",
  "denied",
  "rejected",
  "expired",
  "executing",
  "done",
  "rolled_back",
  "needs_attention",
  "undoing",
  "undone",
] as const;
export type PlanStatus = (typeof PLAN_STATUSES)[number];

// Enough for a real task, few enough for a person to read before they approve it.
export const MIN_PLAN_STEPS = 2;
export const MAX_PLAN_STEPS = 10;

export const CONDITION_OPERATORS = ["eq", "neq", "gt", "gte", "lt", "lte", "in", "nin"] as const;
export type ConditionOperator = (typeof CONDITION_OPERATORS)[number];

export const LIMIT_SCOPES = ["agent", "workspace"] as const;
export type LimitScope = (typeof LIMIT_SCOPES)[number];

export const AUDIT_EVENT_TYPES = [
  "action_requested",
  "action_denied",
  "approval_requested",
  "action_approved",
  "action_rejected",
  "action_executed",
  "action_failed",
  "action_undone",
  "action_expired",
  "undo_failed",
  "group_undone",
  "plan_requested",
  "plan_denied",
  "plan_waiting",
  "plan_approved",
  "plan_rejected",
  "plan_expired",
  "plan_done",
  "plan_rolled_back",
  "plan_needs_attention",
  "plan_undone",
  "policy_created",
  "policy_updated",
  "policy_deleted",
  "integration_updated",
  "settings_updated",
  "user_added",
  "user_role_changed",
  "user_deactivated",
  "user_reactivated",
  "agent_added",
  "agent_paused",
  "agent_resumed",
  "agent_blocked",
  "demo_reset",
  "chain_started",
] as const;
export type AuditEventType = (typeof AUDIT_EVENT_TYPES)[number];

export const ACTOR_TYPES = ["agent", "user", "system"] as const;
export type ActorType = (typeof ACTOR_TYPES)[number];

// When no rule matches an action, the safe default is to ask a human.
export const DEFAULT_DECISION: Decision = "require_approval";

// Changes to who can sign in or connect. "Reset demo data" keeps the people and agents, so it keeps these
// entries too: the record of who was added or switched off never disappears.
export const TEAM_AUDIT_EVENT_TYPES: AuditEventType[] = ["user_added", "user_role_changed", "user_deactivated", "user_reactivated", "agent_added"];

// A limit per company, so a public demo company cannot be filled up.
export const MAX_AGENTS = 20;

// Approvals that nobody decides expire after this many hours, unless an admin chose another number.
export const DEFAULT_APPROVAL_EXPIRY_HOURS = 24;
export const MIN_APPROVAL_EXPIRY_HOURS = 1;
export const MAX_APPROVAL_EXPIRY_HOURS = 24 * 30;

// A demo visitor's own practice company is deleted this long after their last sign-in. Longer than a session (8 hours)
// and than AgentReplay keeps guided-demo recordings (24 hours), so links between the two keep working.
export const PRACTICE_COPY_HOURS = 48;
// A limit on how many exist at once, so the free database can never fill up. Past it, visitors share the main demo company.
export const MAX_PRACTICE_COPIES = 300;

// An action stuck in "executing" or "undoing" for longer than this was interrupted (a crash, a restart).
export const INTERRUPTED_ACTION_TIMEOUT_MS = 10 * 60 * 1000;

// The safety stop (see safetyStop.service) looks at the last this many minutes of one agent's requests.
export const SAFETY_STOP_MINUTES = 10;
export const DEFAULT_SAFETY_STOP_REFUSALS = 5;
export const DEFAULT_SAFETY_STOP_REQUESTS = 60;
