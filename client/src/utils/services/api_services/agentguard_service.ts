import { apiClient } from "./apiClient";
import {
  ActionPlan,
  AddedTeamMember,
  AgentAction,
  AgentSummary,
  ApiEnvelope,
  ApprovalSettings,
  AuditEvent,
  AuditVerification,
  Catalog,
  ChatOutcome,
  CompanyData,
  Connections,
  GuidedRecordingStatus,
  HomeSummary,
  Policy,
  PolicyInput,
  RuleDraft,
  RuleTestResult,
  SafetyStopSettings,
  SessionUser,
  TeamMember,
  UndoGroupResult,
  UserRole,
} from "utils/types";

// Thin wrappers around each endpoint. They return `data` only; the message comes back too when a screen wants it.

async function unwrap<T>(request: Promise<{ data: ApiEnvelope<T> }>) {
  const response = await request;
  return response.data;
}

export const authService = {
  login: (email: string, password: string) =>
    unwrap<{ token: string; user: SessionUser }>(apiClient.post("/auth/login", { email, password })),
};

export const actionService = {
  list: (filters: { status?: string; action?: string } = {}) =>
    unwrap<AgentAction[]>(apiClient.get("/actions", { params: filters })),
  get: (id: string) => unwrap<AgentAction>(apiClient.get(`/actions/${id}`)),
  home: (since: string) => unwrap<HomeSummary>(apiClient.get("/home", { params: { since } })),
  stats: () => unwrap<{ pendingApprovals: number }>(apiClient.get("/actions/stats")),
  approve: (id: string) => unwrap<AgentAction>(apiClient.post(`/actions/${id}/approve`)),
  reject: (id: string, note = "") => unwrap<AgentAction>(apiClient.post(`/actions/${id}/reject`, { note })),
  undo: (id: string) => unwrap<AgentAction>(apiClient.post(`/actions/${id}/undo`)),
  undoGroup: (actionIds: string[]) => unwrap<UndoGroupResult>(apiClient.post("/actions/undo-group", { actionIds })),
};

export const planService = {
  list: (filters: { status?: string } = {}) => unwrap<ActionPlan[]>(apiClient.get("/plans", { params: filters })),
  get: (id: string) => unwrap<ActionPlan>(apiClient.get(`/plans/${id}`)),
  approve: (id: string) => unwrap<ActionPlan>(apiClient.post(`/plans/${id}/approve`)),
  reject: (id: string, note = "") => unwrap<ActionPlan>(apiClient.post(`/plans/${id}/reject`, { note })),
  undo: (id: string) => unwrap<ActionPlan>(apiClient.post(`/plans/${id}/undo`)),
};

export const policyService = {
  list: () => unwrap<Policy[]>(apiClient.get("/policies")),
  catalog: () => unwrap<Catalog>(apiClient.get("/policies/catalog")),
  create: (input: PolicyInput) => unwrap<Policy>(apiClient.post("/policies", input)),
  update: (id: string, input: PolicyInput) => unwrap<Policy>(apiClient.put(`/policies/${id}`, input)),
  remove: (id: string) => unwrap<null>(apiClient.delete(`/policies/${id}`)),
  test: (input: { policy: PolicyInput; policyId?: string; days?: number }) => unwrap<RuleTestResult>(apiClient.post("/policies/test", input)),
  draft: (text: string) => unwrap<RuleDraft>(apiClient.post("/policies/draft", { text })),
};

export const auditService = {
  list: (filters: { type?: string; actorType?: string } = {}) =>
    unwrap<AuditEvent[]>(apiClient.get("/audit", { params: filters })),
  verify: () => unwrap<AuditVerification>(apiClient.get("/audit/verify")),
  exportCsv: async (filters: { type?: string; actorType?: string } = {}) => {
    const response = await apiClient.get("/audit/export", { params: filters, responseType: "blob" });
    return response.data as Blob;
  },
};

export const settingsService = {
  getApprovals: () => unwrap<ApprovalSettings>(apiClient.get("/settings/approvals")),
  saveApprovals: (approvalExpiryHours: number) => unwrap<ApprovalSettings>(apiClient.put("/settings/approvals", { approvalExpiryHours })),
  getSafetyStop: () => unwrap<SafetyStopSettings>(apiClient.get("/settings/safety-stop")),
  saveSafetyStop: (input: SafetyStopSettings) => unwrap<SafetyStopSettings>(apiClient.put("/settings/safety-stop", input)),
};

export const agentService = {
  list: () => unwrap<AgentSummary[]>(apiClient.get("/agents")),
  add: (input: { name: string; description: string }) => unwrap<{ agent: AgentSummary; apiKey: string }>(apiClient.post("/agents", input)),
  rotateKey: (id: string) => unwrap<{ id: string; name: string; apiKey: string }>(apiClient.post(`/agents/${id}/rotate-key`)),
  pause: (id: string) => unwrap<AgentSummary>(apiClient.post(`/agents/${id}/pause`)),
  resume: (id: string) => unwrap<AgentSummary>(apiClient.post(`/agents/${id}/resume`)),
};

export const teamService = {
  list: () => unwrap<TeamMember[]>(apiClient.get("/team")),
  add: (input: { name: string; email: string; role: UserRole }) => unwrap<AddedTeamMember>(apiClient.post("/team", input)),
  changeRole: (id: string, role: UserRole) => unwrap<TeamMember>(apiClient.put(`/team/${id}/role`, { role })),
  deactivate: (id: string) => unwrap<TeamMember>(apiClient.post(`/team/${id}/deactivate`)),
  reactivate: (id: string) => unwrap<TeamMember>(apiClient.post(`/team/${id}/reactivate`)),
};

export const integrationService = {
  get: () => unwrap<Connections>(apiClient.get("/integrations")),
  saveSlackChannel: (slackChannelId: string) => unwrap<Connections>(apiClient.put("/integrations/slack", { slackChannelId })),
  sendSlackTest: () => unwrap<{ sent: boolean }>(apiClient.post("/integrations/slack/test")),
};

export const demoService = {
  // Opens the visitor's own practice company (see visitor.ts). actionId: the action in the link they followed, if any.
  signIn: (input: { email: string; visitorId: string; actionId?: string }) =>
    unwrap<{ token: string; user: SessionUser }>(apiClient.post("/demo/session", input)),
  // attemptId: one per click, so a retried click returns the same booking instead of making another.
  startWalkthrough: (attemptId: string) => unwrap<{ bookingCode: string }>(apiClient.post("/demo/walkthrough", { attemptId })),
  requestGuidedCancellation: (bookingCode: string) => unwrap<AgentAction>(apiClient.post("/demo/walkthrough/request", { bookingCode })),
  guidedRecording: (actionId: string) => unwrap<GuidedRecordingStatus>(apiClient.get(`/demo/walkthrough/actions/${encodeURIComponent(actionId)}/recording`)),
  recording: () => unwrap<{ configured: boolean }>(apiClient.get("/demo/recording")),
  company: () => unwrap<CompanyData>(apiClient.get("/demo/company")),
  reset: () => unwrap<{ reset: boolean }>(apiClient.post("/demo/reset")),
  act: (input: { action: string; params: Record<string, unknown>; reason: string; onBehalfOf: string }) =>
    unwrap<AgentAction>(apiClient.post("/demo/playground/act", input)),
  plan: (input: { title: string; steps: { action: string; params: Record<string, unknown>; reason: string }[]; onBehalfOf: string }) =>
    unwrap<ActionPlan>(apiClient.post("/demo/playground/plan", input)),
  chat: (instruction: string, onBehalfOf: string) =>
    unwrap<{ message: string; outcomes: ChatOutcome[] }>(apiClient.post("/demo/playground/chat", { instruction, onBehalfOf })),
};
