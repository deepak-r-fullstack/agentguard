import express, { Router } from "express";
import rateLimit from "express-rate-limit";
import { env, isTest } from "../config/env";
import { asyncHandler } from "../helpers/asyncHandler";
import { authenticateAgent, authenticateUser, authorizeRoles } from "../middlewares/auth.middleware";
import { validateRequest } from "../middlewares/validateRequest.middleware";
import { policyInputSchema } from "../services/policy/policySchemas";

import * as authController from "../controllers/auth.controller";
import * as agentApiController from "../controllers/agentApi.controller";
import * as actionsController from "../controllers/actions.controller";
import * as plansController from "../controllers/plans.controller";
import * as policiesController from "../controllers/policies.controller";
import * as auditController from "../controllers/audit.controller";
import * as agentsController from "../controllers/agents.controller";
import * as demoController from "../controllers/demo.controller";
import * as mcpController from "../controllers/mcp.controller";
import * as integrationsController from "../controllers/integrations.controller";
import * as slackController from "../controllers/slack.controller";
import * as teamController from "../controllers/team.controller";
import * as settingsController from "../controllers/settings.controller";
import { NotFoundError } from "../helpers/errors";

const router = Router();

// Rate limits: slow down password guessing and runaway agent loops.
const loginLimiter = rateLimit({ windowMs: 15 * 60 * 1000, limit: isTest ? 1000 : 20, standardHeaders: true, legacyHeaders: false });
const agentLimiter = rateLimit({ windowMs: 60 * 1000, limit: isTest ? 10000 : 120, standardHeaders: true, legacyHeaders: false });

// Slack's button clicks: one call per click, so a generous limit only stops floods.
const slackLimiter = rateLimit({ windowMs: 60 * 1000, limit: isTest ? 10000 : 300, standardHeaders: true, legacyHeaders: false });

const demoOnly = (_req: unknown, _res: unknown, next: (err?: unknown) => void) =>
  env.DEMO_MODE ? next() : next(new NotFoundError("Demo features are turned off."));

router.get("/health", (_req, res) => {
  res.json({ success: true, message: "AgentGuard is running." });
});

// ---------- people: sign in ----------
router.post("/auth/login", loginLimiter, validateRequest(authController.loginSchema), asyncHandler(authController.loginUser));
router.get("/auth/me", authenticateUser, asyncHandler(authController.getCurrentUser));

// ---------- agents: the guarded API ----------
router.get("/agent/catalog", agentLimiter, authenticateAgent, asyncHandler(agentApiController.getAgentCatalog));
router.post(
  "/agent/actions",
  agentLimiter,
  authenticateAgent,
  validateRequest(agentApiController.agentActionRequestSchema),
  asyncHandler(agentApiController.submitAgentAction)
);
router.post(
  "/agent/plans",
  agentLimiter,
  authenticateAgent,
  validateRequest(agentApiController.agentPlanRequestSchema),
  asyncHandler(agentApiController.submitAgentPlan)
);
router.get("/agent/plans/:id", agentLimiter, authenticateAgent, asyncHandler(agentApiController.getAgentPlanStatus));
router.get("/agent/actions/:id", agentLimiter, authenticateAgent, asyncHandler(agentApiController.getAgentActionStatus));

// ---------- agents: MCP (Model Context Protocol), same guard behind it ----------
router.post("/mcp", agentLimiter, authenticateAgent, asyncHandler(mcpController.handleMcpRequest));
router.get("/mcp", agentLimiter, mcpController.rejectMcpMethod);
router.delete("/mcp", agentLimiter, mcpController.rejectMcpMethod);

// ---------- people: actions, approvals, undo ----------
router.get(
  "/actions",
  authenticateUser,
  validateRequest(actionsController.listActionsQuerySchema, "query"),
  asyncHandler(actionsController.getActions)
);
router.get("/home", authenticateUser, validateRequest(actionsController.homeQuerySchema, "query"), asyncHandler(actionsController.getHome));
router.post(
  "/actions/undo-group",
  authenticateUser,
  authorizeRoles("admin", "manager"),
  validateRequest(actionsController.undoGroupSchema),
  asyncHandler(actionsController.undoGroup)
);
router.get("/actions/stats", authenticateUser, asyncHandler(actionsController.getActionStats));
router.get("/actions/:id", authenticateUser, asyncHandler(actionsController.getActionDetail));
router.post("/actions/:id/approve", authenticateUser, authorizeRoles("admin", "manager"), asyncHandler(actionsController.approve));
router.post(
  "/actions/:id/reject",
  authenticateUser,
  authorizeRoles("admin", "manager"),
  validateRequest(actionsController.rejectActionSchema),
  asyncHandler(actionsController.reject)
);
router.post("/actions/:id/undo", authenticateUser, authorizeRoles("admin", "manager"), asyncHandler(actionsController.undo));

// ---------- people: plans (several actions, one decision) ----------
router.get("/plans", authenticateUser, validateRequest(plansController.listPlansQuerySchema, "query"), asyncHandler(plansController.getPlans));
router.get("/plans/:id", authenticateUser, asyncHandler(plansController.getPlanDetail));
router.post("/plans/:id/approve", authenticateUser, authorizeRoles("admin", "manager"), asyncHandler(plansController.approve));
router.post(
  "/plans/:id/reject",
  authenticateUser,
  authorizeRoles("admin", "manager"),
  validateRequest(actionsController.rejectActionSchema),
  asyncHandler(plansController.reject)
);
router.post("/plans/:id/undo", authenticateUser, authorizeRoles("admin", "manager"), asyncHandler(plansController.undo));

// ---------- people: rules ----------
router.get("/policies", authenticateUser, asyncHandler(policiesController.getPolicies));
router.get("/policies/catalog", authenticateUser, asyncHandler(policiesController.getCatalog));
router.post(
  "/policies/draft",
  authenticateUser,
  authorizeRoles("admin"),
  validateRequest(policiesController.draftPolicySchema),
  asyncHandler(policiesController.draftPolicy)
);
router.post(
  "/policies/test",
  authenticateUser,
  authorizeRoles("admin"),
  validateRequest(policiesController.testPolicySchema),
  asyncHandler(policiesController.testPolicy)
);
router.post(
  "/policies",
  authenticateUser,
  authorizeRoles("admin"),
  validateRequest(policyInputSchema),
  asyncHandler(policiesController.addPolicy)
);
router.put(
  "/policies/:id",
  authenticateUser,
  authorizeRoles("admin"),
  validateRequest(policyInputSchema),
  asyncHandler(policiesController.editPolicy)
);
router.delete("/policies/:id", authenticateUser, authorizeRoles("admin"), asyncHandler(policiesController.removePolicy));

// ---------- people: audit ----------
router.get(
  "/audit",
  authenticateUser,
  validateRequest(auditController.auditQuerySchema, "query"),
  asyncHandler(auditController.getAuditEvents)
);
router.get("/audit/verify", authenticateUser, asyncHandler(auditController.verifyAudit));
router.get(
  "/audit/export",
  authenticateUser,
  authorizeRoles("admin", "auditor"),
  validateRequest(auditController.auditQuerySchema, "query"),
  asyncHandler(auditController.exportAuditCsv)
);

// ---------- people: settings (how long approvals wait, the safety stop) ----------
router.get("/settings/approvals", authenticateUser, asyncHandler(settingsController.getApprovalSettings));
router.put(
  "/settings/approvals",
  authenticateUser,
  authorizeRoles("admin"),
  validateRequest(settingsController.approvalSettingsSchema),
  asyncHandler(settingsController.saveApprovalSettings)
);

router.get("/settings/safety-stop", authenticateUser, asyncHandler(settingsController.getSafetyStop));
router.put(
  "/settings/safety-stop",
  authenticateUser,
  authorizeRoles("admin"),
  validateRequest(settingsController.safetyStopSchema),
  asyncHandler(settingsController.saveSafetyStop)
);

// ---------- people: agent keys ----------
router.get("/agents", authenticateUser, authorizeRoles("admin"), asyncHandler(agentsController.getAgents));
router.post("/agents", authenticateUser, authorizeRoles("admin"), validateRequest(agentsController.addAgentSchema), asyncHandler(agentsController.add));
router.post("/agents/:id/rotate-key", authenticateUser, authorizeRoles("admin"), asyncHandler(agentsController.rotateKey));
router.post("/agents/:id/pause", authenticateUser, authorizeRoles("admin"), asyncHandler(agentsController.pause));
router.post("/agents/:id/resume", authenticateUser, authorizeRoles("admin"), asyncHandler(agentsController.resume));

// ---------- people: team (admin adds and manages people, no database needed) ----------
router.get("/team", authenticateUser, authorizeRoles("admin"), asyncHandler(teamController.getTeam));
router.post(
  "/team",
  authenticateUser,
  authorizeRoles("admin"),
  validateRequest(teamController.addMemberSchema),
  asyncHandler(teamController.addMember)
);
router.put(
  "/team/:id/role",
  authenticateUser,
  authorizeRoles("admin"),
  validateRequest(teamController.changeRoleSchema),
  asyncHandler(teamController.changeRole)
);
router.post("/team/:id/deactivate", authenticateUser, authorizeRoles("admin"), asyncHandler(teamController.deactivate));
router.post("/team/:id/reactivate", authenticateUser, authorizeRoles("admin"), asyncHandler(teamController.reactivate));

// ---------- people: connections (MCP address, Slack) ----------
router.get("/integrations", authenticateUser, authorizeRoles("admin"), asyncHandler(integrationsController.getIntegrations));
router.put(
  "/integrations/slack",
  authenticateUser,
  authorizeRoles("admin"),
  validateRequest(integrationsController.slackChannelSchema),
  asyncHandler(integrationsController.saveSlackChannel)
);
router.post("/integrations/slack/test", authenticateUser, authorizeRoles("admin"), asyncHandler(integrationsController.sendSlackTest));
// Called by Slack, not by a signed-in person. Slack sends a form; we need its exact bytes to check the signature.
router.post(
  "/integrations/slack/interactions",
  slackLimiter,
  express.raw({ type: "application/x-www-form-urlencoded", limit: "100kb" }),
  asyncHandler(slackController.receiveSlackInteraction)
);

// ---------- demo ----------
router.post("/demo/session", demoOnly, loginLimiter, validateRequest(demoController.practiceSignInSchema), asyncHandler(demoController.practiceSignIn));
// Separate from agent traffic: limits practice-data creation without slowing ordinary approvals.
const walkthroughLimiter = rateLimit({ windowMs: 60 * 60 * 1000, limit: isTest ? 1000 : 10, standardHeaders: true, legacyHeaders: false });
router.post(
  "/demo/walkthrough",
  demoOnly,
  authenticateUser,
  authorizeRoles("admin", "manager"),
  walkthroughLimiter,
  validateRequest(demoController.startWalkthroughSchema),
  asyncHandler(demoController.startWalkthrough)
);
// The guided request and its recording status. Ordinary approve / reject / undo endpoints do the rest.
router.post(
  "/demo/walkthrough/request",
  demoOnly,
  authenticateUser,
  authorizeRoles("admin", "manager"),
  validateRequest(demoController.guidedRequestSchema),
  asyncHandler(demoController.requestGuidedCancellation)
);
router.get("/demo/walkthrough/actions/:id/recording", demoOnly, authenticateUser, asyncHandler(demoController.getGuidedRecording));
router.get("/demo/recording", demoOnly, authenticateUser, asyncHandler(demoController.getRecordingStatus));
router.get("/demo/company", authenticateUser, asyncHandler(demoController.getCompanyData));
router.post("/demo/reset", demoOnly, authenticateUser, authorizeRoles("admin", "manager"), asyncHandler(demoController.resetDemo));
router.post(
  "/demo/playground/act",
  demoOnly,
  authenticateUser,
  authorizeRoles("admin", "manager"),
  validateRequest(demoController.playgroundActionSchema),
  asyncHandler(demoController.playgroundAct)
);
router.post(
  "/demo/playground/plan",
  demoOnly,
  authenticateUser,
  authorizeRoles("admin", "manager"),
  validateRequest(demoController.playgroundPlanSchema),
  asyncHandler(demoController.playgroundPlan)
);
router.post(
  "/demo/playground/chat",
  demoOnly,
  authenticateUser,
  authorizeRoles("admin", "manager"),
  validateRequest(demoController.playgroundChatSchema),
  asyncHandler(demoController.playgroundChat)
);

export default router;
