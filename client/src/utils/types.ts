// Shapes returned by the AgentGuard API (see server controllers).

export type UserRole = "admin" | "manager" | "auditor";
export type Decision = "allow" | "require_approval" | "deny";
export type ActionStatus =
  | "pending_approval"
  | "denied"
  | "rejected"
  | "expired"
  | "executing"
  | "done"
  | "failed"
  | "undoing"
  | "undone"
  | "planned"
  | "skipped";

export type PlanStatus = Exclude<ActionStatus, "failed" | "planned" | "skipped"> | "rolled_back" | "needs_attention";

export interface SessionUser {
  id: string;
  name: string;
  email: string;
  role: UserRole;
  workspaceId: string;
  workspaceName: string;
  // True for a demo visitor in their own practice company (older sessions do not have it).
  practiceCopy?: boolean;
}

export interface ApiEnvelope<T> {
  success: boolean;
  message: string;
  data: T;
}

export interface TimelineEvent {
  id: string;
  type: string;
  actor: { type: "agent" | "user" | "system"; id: string; name: string };
  summary: string;
  createdAt: string;
}

export interface AgentAction {
  recording?: { runId: string; url: string; state: "queued" };
  id: string;
  action: string;
  actionLabel: string;
  agentName: string;
  onBehalfOf: string;
  summary: string;
  reason: string;
  params: Record<string, unknown>;
  facts: Record<string, unknown>;
  decision: Decision;
  decisionReasons: string[];
  irreversible: boolean;
  status: ActionStatus;
  canUndo: boolean;
  // Set when this action is one step of a plan: those are decided and undone together.
  plan?: { id: string; step: number; of: number; title: string };
  // True for the guided walkthrough's practice booking (its journey can be recorded in AgentReplay).
  guidedDemo?: boolean;
  result: Record<string, unknown> | null;
  errorMessage: string;
  approvedBy: string;
  rejectedBy: string;
  undoneBy: string;
  createdAt: string;
  expiresAt?: string;
  decidedAt?: string;
  executedAt?: string;
  undoneAt?: string;
  timeline?: TimelineEvent[];
}

// Several actions an agent asked for as one request: one decision, run in order, put back together.
export interface ActionPlan {
  id: string;
  title: string;
  reason: string;
  agentName: string;
  onBehalfOf: string;
  decision: Decision;
  decisionReasons: string[];
  status: PlanStatus;
  errorMessage: string;
  failedStep?: number;
  approvedBy: string;
  rejectedBy: string;
  undoneBy: string;
  canUndo: boolean;
  createdAt: string;
  expiresAt?: string;
  steps: AgentAction[];
}

export interface HomeSummary {
  waiting: {
    count: number;
    items: AgentAction[];
    plans: { id: string; title: string; steps: number; agentName: string; expiresAt?: string }[];
  };
  blockedToday: { count: number; items: AgentAction[] };
  undoable: { count: number; days: number; items: AgentAction[] };
  pausedAgents: string[];
}

// What happened to each action of a group undo.
export interface UndoGroupResult {
  undone: number;
  notUndone: number;
  items: { id: string; summary: string; undone: boolean; reason: string }[];
}

export type ConditionOperator = "eq" | "neq" | "gt" | "gte" | "lt" | "lte" | "in" | "nin";

export interface PolicyCondition {
  field: string;
  op: ConditionOperator;
  value: number | string | boolean | (number | string)[];
}

export interface PolicyDailyLimit {
  scope: "agent" | "workspace";
  sumField: string;
  max: number;
}

export interface Policy {
  id: string;
  name: string;
  action: string;
  effect: Decision;
  conditions: PolicyCondition[];
  dailyLimit: PolicyDailyLimit | null;
  enabled: boolean;
  sourceText: string;
  createdAt: string;
}

export type PolicyInput = Omit<Policy, "id" | "createdAt">;

export interface RuleField {
  path: string;
  label: string;
  type: "number" | "string" | "boolean";
}

// One box of the form for an action's details.
export interface InputField {
  name: string;
  label: string;
  type: "booking" | "customer" | "number" | "date" | "email" | "text" | "longText";
  min?: number;
  max?: number;
}

export interface CatalogAction {
  key: string;
  label: string;
  description: string;
  irreversible: boolean;
  canUndo: boolean;
  ruleFields: RuleField[];
  inputFields: InputField[];
  exampleParams: Record<string, unknown>;
}

export interface Catalog {
  actions: CatalogAction[];
  ai: { provider: string; model: string; configured: boolean };
}

export interface RuleDraft {
  draft: PolicyInput;
  explanation: string;
  valid: boolean;
  issues: string[];
}

// What "Test this rule" found: the same past requests, decided with and without the rule.
export interface RuleTestResult {
  days: number;
  checked: number;
  limited: boolean;
  matched: number;
  changed: number;
  outcomes: { before: Record<Decision, number>; after: Record<Decision, number> };
  examples: { id: string; summary: string; agentName: string; createdAt: string; before: Decision; after: Decision }[];
}

export interface AuditEvent {
  id: string;
  type: string;
  actionId: string | null;
  actor: { type: "agent" | "user" | "system"; id: string; name: string };
  onBehalfOf: string;
  summary: string;
  createdAt: string;
}

// Result of walking the audit log's hash chain (GET /audit/verify).
export type AuditVerification =
  | { ok: true; checked: number; legacyEvents: number; headHash: string; verifiedAt: string }
  | {
      ok: false;
      checked: number;
      legacyEvents: number;
      brokenAt: { seq: number; id: string; type: string; createdAt: string; reason: string };
      verifiedAt: string;
    };

export interface ApprovalSettings {
  approvalExpiryHours: number;
}

// Pauses an agent by itself after many refused requests, or many requests, in 10 minutes.
export interface SafetyStopSettings {
  enabled: boolean;
  maxRefusals: number;
  maxRequests: number;
}

export interface CompanyData {
  customers: { code: string; name: string; email: string }[];
  bookings: {
    code: string;
    title: string;
    customerName: string;
    customerCode: string;
    startsAt: string;
    amount: number;
    status: "confirmed" | "cancelled";
    refundAmount: number;
    discountPercent: number;
    updatedAt: string;
  }[];
  outbox: { id: string; customerName: string; subject: string; sentAt: string }[];
}

export interface AgentSummary {
  id: string;
  name: string;
  description: string;
  apiKeyPreview: string;
  active: boolean; // false = paused
  pausedBy: string;
  pausedAt?: string;
  pausedReason: string; // why the safety stop paused it; empty when a person did
  blockedWhilePaused: number;
}

export interface TeamMember {
  id: string;
  name: string;
  email: string;
  role: UserRole;
  active: boolean;
  createdAt: string;
}

export interface AddedTeamMember {
  member: TeamMember;
  temporaryPassword: string;
}

export interface Connections {
  slack: { configured: boolean; channelId: string };
}

export interface ChatOutcome {
  planned: { action: string; params: Record<string, unknown>; reason: string };
  outcome: AgentAction | null;
  error: string | null;
}

// Where a guided journey's AgentReplay recording stands. "waiting": nobody has decided yet, so there is nothing to record.
export type GuidedRecordingState = "waiting" | "pending" | "available" | "unavailable";
export interface GuidedRecordingStatus {
  state: GuidedRecordingState;
  message: string;
  url?: string;
}
