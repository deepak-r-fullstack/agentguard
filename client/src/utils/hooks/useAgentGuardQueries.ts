import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import {
  actionService,
  agentService,
  auditService,
  demoService,
  integrationService,
  planService,
  policyService,
  settingsService,
  teamService,
} from "utils/services/api_services/agentguard_service";
import { getErrorMessage, isNotFoundError } from "utils/services/api_services/apiClient";
import { showToast } from "utils/store/toastStore";
import { PolicyInput, SafetyStopSettings, UserRole } from "utils/types";

// React Query hooks, one per screen need. Mutations refresh every list an action
// can change, so screens never show stale state after Approve or Undo.

export const queryKeys = {
  actions: (filters: object) => ["actions", filters] as const,
  action: (id: string) => ["action", id] as const,
  plans: (filters: object) => ["plans", filters] as const,
  plan: (id: string) => ["plan", id] as const,
  home: ["home"] as const,
  stats: ["actions-stats"] as const,
  policies: ["policies"] as const,
  catalog: ["catalog"] as const,
  audit: (filters: object) => ["audit", filters] as const,
  company: ["company"] as const,
  agents: ["agents"] as const,
  connections: ["connections"] as const,
  approvalSettings: ["settings", "approvals"] as const,
  safetyStop: ["settings", "safety-stop"] as const,
  team: ["team"] as const,
  guidedRecording: (id: string) => ["guided-recording", id] as const,
};

// Approvals arrive from agents at any time, so these lists refresh themselves.
const LIVE_REFRESH_MS = 5000;

export function useActions(filters: { status?: string; action?: string } = {}) {
  return useQuery({
    queryKey: queryKeys.actions(filters),
    queryFn: () => actionService.list(filters).then((response) => response.data),
    refetchInterval: LIVE_REFRESH_MS,
  });
}

export function useActionDetail(id: string | null) {
  return useQuery({
    queryKey: queryKeys.action(id || ""),
    queryFn: () => actionService.get(id as string).then((response) => response.data),
    enabled: Boolean(id),
    refetchInterval: (query) => ["pending_approval", "executing", "undoing"].includes(query.state.data?.status || "") ? LIVE_REFRESH_MS : false,
    // A wrong or foreign id will not become right by asking again (people can arrive here from a link).
    retry: (failureCount, error) => !isNotFoundError(error) && failureCount < 1,
  });
}

export function usePlans(filters: { status?: string } = {}) {
  return useQuery({
    queryKey: queryKeys.plans(filters),
    queryFn: () => planService.list(filters).then((response) => response.data),
    refetchInterval: LIVE_REFRESH_MS,
  });
}

export function usePlanDetail(id: string) {
  return useQuery({
    queryKey: queryKeys.plan(id),
    queryFn: () => planService.get(id).then((response) => response.data),
    refetchInterval: (query) => (["pending_approval", "executing", "undoing"].includes(query.state.data?.status || "") ? LIVE_REFRESH_MS : false),
  });
}

// A recording is sent in the background after the decision, so this checks every few seconds until it is ready or
// known to be unavailable. Waiting for a decision also keeps checking (the decision may come from another tab or Slack).
export function useGuidedRecording(actionId: string | null) {
  return useQuery({
    queryKey: queryKeys.guidedRecording(actionId || ""),
    queryFn: () => demoService.guidedRecording(actionId as string).then((response) => response.data),
    enabled: Boolean(actionId),
    refetchInterval: (query) => (["waiting", "pending"].includes(query.state.data?.state || "") ? 3000 : false),
    retry: (failureCount, error) => !isNotFoundError(error) && failureCount < 2,
  });
}

export function useHomeSummary() {
  return useQuery({
    queryKey: queryKeys.home,
    queryFn: () => actionService.home(new Date(new Date().setHours(0, 0, 0, 0)).toISOString()).then((response) => response.data),
    refetchInterval: LIVE_REFRESH_MS,
  });
}

export function useActionStats() {
  return useQuery({
    queryKey: queryKeys.stats,
    queryFn: () => actionService.stats().then((response) => response.data),
    refetchInterval: LIVE_REFRESH_MS,
  });
}

export function usePolicies() {
  return useQuery({ queryKey: queryKeys.policies, queryFn: () => policyService.list().then((response) => response.data) });
}

export function useCatalog() {
  return useQuery({
    queryKey: queryKeys.catalog,
    queryFn: () => policyService.catalog().then((response) => response.data),
    staleTime: 5 * 60 * 1000,
  });
}

export function useAuditEvents(filters: { type?: string; actorType?: string } = {}) {
  return useQuery({
    queryKey: queryKeys.audit(filters),
    queryFn: () => auditService.list(filters).then((response) => response.data),
  });
}

// Shares the "audit" key prefix, so every refresh of the audit log also re-checks the history.
export function useAuditVerification() {
  return useQuery({
    queryKey: ["audit", "verify"] as const,
    queryFn: () => auditService.verify().then((response) => response.data),
  });
}

export function useApprovalSettings() {
  return useQuery({
    queryKey: queryKeys.approvalSettings,
    queryFn: () => settingsService.getApprovals().then((response) => response.data),
  });
}

export function useSafetyStop() {
  return useQuery({
    queryKey: queryKeys.safetyStop,
    queryFn: () => settingsService.getSafetyStop().then((response) => response.data),
  });
}

export function useCompanyData() {
  return useQuery({
    queryKey: queryKeys.company,
    queryFn: () => demoService.company().then((response) => response.data),
    refetchInterval: LIVE_REFRESH_MS,
  });
}

export function useAgents() {
  return useQuery({
    queryKey: queryKeys.agents,
    queryFn: () => agentService.list().then((response) => response.data),
    refetchInterval: LIVE_REFRESH_MS, // shows a paused agent that is still trying
  });
}

export function useTeam() {
  return useQuery({ queryKey: queryKeys.team, queryFn: () => teamService.list().then((response) => response.data) });
}

export function useConnections() {
  return useQuery({ queryKey: queryKeys.connections, queryFn: () => integrationService.get().then((response) => response.data) });
}

// ---------- mutations ----------

function useRefreshEverything() {
  const queryClient = useQueryClient();
  return () => {
    ["home", "actions", "action", "plans", "plan", "actions-stats", "audit", "company", "policies", "agents", "guided-recording"].forEach((key) =>
      queryClient.invalidateQueries({ queryKey: [key] })
    );
  };
}

type ActionVerb = "approve" | "reject" | "undo";

export function useActionDecision(verb: ActionVerb) {
  const refresh = useRefreshEverything();
  return useMutation({
    mutationFn: (input: { id: string; note?: string }) => {
      if (verb === "approve") return actionService.approve(input.id);
      if (verb === "reject") return actionService.reject(input.id, input.note);
      return actionService.undo(input.id);
    },
    onSuccess: (response) => {
      const failed = response.data.status === "failed";
      showToast(failed ? `Approved, but it failed: ${response.data.errorMessage}` : response.message, failed ? "error" : "success");
      refresh();
    },
    onError: (error) => {
      showToast(getErrorMessage(error), "error");
      refresh();
    },
  });
}

export function usePlanDecision(verb: ActionVerb) {
  const refresh = useRefreshEverything();
  return useMutation({
    mutationFn: (input: { id: string; note?: string }) => {
      if (verb === "approve") return planService.approve(input.id);
      if (verb === "reject") return planService.reject(input.id, input.note);
      return planService.undo(input.id);
    },
    onSuccess: (response) => {
      const { status, errorMessage } = response.data;
      const stopped = status === "rolled_back" || status === "needs_attention";
      showToast(stopped ? `${response.message} ${errorMessage}` : response.message, stopped ? "error" : "success");
      refresh();
    },
    onError: (error) => {
      showToast(getErrorMessage(error), "error");
      refresh();
    },
  });
}

// The screen shows the full result, so there is no toast when it works.
export function useUndoGroup() {
  const refresh = useRefreshEverything();
  return useMutation({
    mutationFn: actionService.undoGroup,
    onError: (error) => showToast(getErrorMessage(error), "error"),
    onSettled: () => refresh(),
  });
}

export function useSavePolicy() {
  const refresh = useRefreshEverything();
  return useMutation({
    mutationFn: (input: { id?: string; policy: PolicyInput }) =>
      input.id ? policyService.update(input.id, input.policy) : policyService.create(input.policy),
    onSuccess: (response) => {
      showToast(response.message);
      refresh();
    },
    onError: (error) => showToast(getErrorMessage(error), "error"),
  });
}

export function useDeletePolicy() {
  const refresh = useRefreshEverything();
  return useMutation({
    mutationFn: (id: string) => policyService.remove(id),
    onSuccess: (response) => {
      showToast(response.message);
      refresh();
    },
    onError: (error) => showToast(getErrorMessage(error), "error"),
  });
}

export function useTestPolicy() {
  return useMutation({
    mutationFn: policyService.test,
    onError: (error) => showToast(getErrorMessage(error), "error"),
  });
}

export function useDraftPolicy() {
  return useMutation({
    mutationFn: (text: string) => policyService.draft(text),
    onError: (error) => showToast(getErrorMessage(error), "error"),
  });
}

export function usePlaygroundAct() {
  const refresh = useRefreshEverything();
  return useMutation({
    mutationFn: demoService.act,
    onSettled: () => refresh(),
  });
}

export function usePlaygroundPlan() {
  const refresh = useRefreshEverything();
  return useMutation({ mutationFn: demoService.plan, onSettled: () => refresh() });
}

export function usePlaygroundChat() {
  const refresh = useRefreshEverything();
  return useMutation({
    mutationFn: (input: { instruction: string; onBehalfOf: string }) => demoService.chat(input.instruction, input.onBehalfOf),
    onError: (error) => showToast(getErrorMessage(error), "error"),
    onSettled: () => refresh(),
  });
}

export function useResetDemo() {
  const refresh = useRefreshEverything();
  return useMutation({
    mutationFn: demoService.reset,
    onSuccess: (response) => {
      showToast(response.message);
      refresh();
    },
    onError: (error) => showToast(getErrorMessage(error), "error"),
  });
}

// The screen shows the new key, so there is no toast when it works.
export function useAddAgent() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: agentService.add,
    onSuccess: () => ["agents", "audit"].forEach((key) => queryClient.invalidateQueries({ queryKey: [key] })),
    onError: (error) => showToast(getErrorMessage(error), "error"),
  });
}

export function useRotateAgentKey() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (id: string) => agentService.rotateKey(id),
    onSuccess: () => queryClient.invalidateQueries({ queryKey: queryKeys.agents }),
    onError: (error) => showToast(getErrorMessage(error), "error"),
  });
}

// The emergency stop and its opposite. Both are written to the audit log.
export function useSetAgentPaused() {
  const queryClient = useQueryClient();
  const refresh = () => ["home", "agents", "audit"].forEach((key) => queryClient.invalidateQueries({ queryKey: [key] }));
  return useMutation({
    mutationFn: (input: { id: string; paused: boolean }) => (input.paused ? agentService.pause(input.id) : agentService.resume(input.id)),
    onSuccess: (response) => {
      showToast(response.message);
      refresh();
    },
    onError: (error) => {
      showToast(getErrorMessage(error), "error");
      refresh();
    },
  });
}

// Every team change is also an Audit log entry, so both lists are refreshed.
function useRefreshTeam() {
  const queryClient = useQueryClient();
  return () => {
    ["team", "audit"].forEach((key) => queryClient.invalidateQueries({ queryKey: [key] }));
  };
}

export function useAddTeamMember() {
  const refresh = useRefreshTeam();
  return useMutation({
    mutationFn: teamService.add,
    onSuccess: refresh,
    onError: (error) => showToast(getErrorMessage(error), "error"),
  });
}

export function useChangeTeamRole() {
  const refresh = useRefreshTeam();
  return useMutation({
    mutationFn: (input: { id: string; role: UserRole }) => teamService.changeRole(input.id, input.role),
    onSuccess: (response) => {
      showToast(response.message);
      refresh();
    },
    onError: (error) => {
      showToast(getErrorMessage(error), "error");
      refresh();
    },
  });
}

export function useSetTeamMemberActive() {
  const refresh = useRefreshTeam();
  return useMutation({
    mutationFn: (input: { id: string; active: boolean }) => (input.active ? teamService.reactivate(input.id) : teamService.deactivate(input.id)),
    onSuccess: (response) => {
      showToast(response.message);
      refresh();
    },
    onError: (error) => {
      showToast(getErrorMessage(error), "error");
      refresh();
    },
  });
}

export function useSaveApprovalSettings() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (approvalExpiryHours: number) => settingsService.saveApprovals(approvalExpiryHours),
    onSuccess: (response) => {
      showToast(response.message);
      ["settings", "audit"].forEach((key) => queryClient.invalidateQueries({ queryKey: [key] }));
    },
    onError: (error) => showToast(getErrorMessage(error), "error"),
  });
}

export function useSaveSafetyStop() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (input: SafetyStopSettings) => settingsService.saveSafetyStop(input),
    onSuccess: (response) => {
      showToast(response.message);
      ["settings", "audit"].forEach((key) => queryClient.invalidateQueries({ queryKey: [key] }));
    },
    onError: (error) => showToast(getErrorMessage(error), "error"),
  });
}

export function useSaveSlackChannel() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (slackChannelId: string) => integrationService.saveSlackChannel(slackChannelId),
    onSuccess: (response) => {
      showToast(response.message);
      queryClient.invalidateQueries({ queryKey: queryKeys.connections });
    },
    onError: (error) => showToast(getErrorMessage(error), "error"),
  });
}

export function useSendSlackTest() {
  return useMutation({
    mutationFn: integrationService.sendSlackTest,
    onSuccess: (response) => showToast(response.message),
    onError: (error) => showToast(getErrorMessage(error), "error"),
  });
}
