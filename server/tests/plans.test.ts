import request from "supertest";
import { Types } from "mongoose";
import { createApp } from "../src/app";
import { actionRegistry } from "../src/services/actions/actionRegistry";
import { ActionPlan } from "../src/models/actionPlan.model";
import { ActionRecord } from "../src/models/actionRecord.model";
import { AuditEvent } from "../src/models/auditEvent.model";
import { Booking, Outbox } from "../src/models/demo.model";
import { UsageCounter } from "../src/models/usageCounter.model";
import { expireOverduePlans, recoverInterruptedPlans } from "../src/services/actions/plan.service";
import { recoverInterruptedActions } from "../src/services/actions/recovery.service";
import { verifyAuditChain } from "../src/services/audit/audit.service";
import { DEMO_PASSWORD, seedDemoData } from "../src/services/demo/demo.service";
import { startTestDb, stopTestDb } from "./helpers/testDb";

// Plans: several actions, one decision, and never half done.

const app = createApp();
let admin: string;
let manager: string;
let agentKey: string;
let globexKey: string;
let workspaceId: Types.ObjectId;
let keyNumber = 0;

const authed = (token: string) => ({ authorization: `Bearer ${token}` });
const login = async (email: string) => (await request(app).post("/api/auth/login").send({ email, password: DEMO_PASSWORD })).body.data.token as string;
const inDays = (days: number) => new Date(Date.now() + days * 86400000).toISOString().slice(0, 10);

const move = (bookingCode: string) => ({ action: "booking.reschedule", params: { bookingCode, newStartDate: inDays(50) } });
const cancel = (bookingCode: string) => ({ action: "booking.cancel", params: { bookingCode } });
const discount = (bookingCode: string, percent = 10) => ({ action: "booking.applyDiscount", params: { bookingCode, percent } });
const email = { action: "notification.sendEmail", params: { customerCode: "CU-103", subject: "Your new date", body: "Hello Ananya" } };

const send = (steps: object[], extra: object = {}, key = agentKey) =>
  request(app)
    .post("/api/agent/plans")
    .set("x-agent-key", key)
    .send({ title: "Help Ananya", steps, onBehalfOf: "Ravi (support team)", idempotencyKey: `plan-test-${++keyNumber}`, ...extra });
const decide = (id: string, verb: "approve" | "reject" | "undo", token = manager) => request(app).post(`/api/plans/${id}/${verb}`).set(authed(token)).send({});
const booking = async (code: string) => (await Booking.findOne({ workspaceId, code }).lean())!;
const auditTypes = async () => (await AuditEvent.find({ workspaceId }).sort({ seq: 1 }).lean()).map((event) => event.type);
const refundsHeld = async () => (await UsageCounter.findOne({ workspaceId, action: "booking.cancel" }).lean())?.total || 0;

beforeAll(startTestDb);
afterAll(stopTestDb);
afterEach(() => jest.restoreAllMocks());
beforeEach(async () => {
  const seeded = await seedDemoData();
  agentKey = seeded.agentKeys.find((key) => key.agentName === "Support Copilot")!.apiKey;
  globexKey = seeded.agentKeys.find((key) => key.agentName === "Globex Assistant")!.apiKey;
  workspaceId = new Types.ObjectId(seeded.workspaces.find((workspace) => workspace.name === "Acme Travels")!.workspaceId);
  [admin, manager] = [await login("admin@acme.test"), await login("manager@acme.test")];
});

describe("one decision for the whole plan", () => {
  it("runs at once when the rules allow every step", async () => {
    const res = await send([move("BK-1003"), discount("BK-1003")]);
    expect(res.status).toBe(200);
    expect(res.body.data).toMatchObject({ status: "done", decision: "allow", steps: [{ step: 1, status: "done" }, { step: 2, status: "done" }] });
    expect(await booking("BK-1003")).toMatchObject({ discountPercent: 10, amount: 3510 });
    expect(await auditTypes()).toEqual(["plan_requested", "action_executed", "action_executed", "plan_done"]);
    expect((await verifyAuditChain(workspaceId)).ok).toBe(true);
  });

  it("waits as a whole when one step needs a person, then one approval runs every step in order", async () => {
    const res = await send([move("BK-1003"), discount("BK-1003"), email]);
    expect(res.status).toBe(202);
    expect(res.body.data).toMatchObject({ status: "pending_approval", reasons: [expect.stringContaining("Step 3:"), expect.stringContaining("Step 3:")] });
    expect((await booking("BK-1003")).discountPercent).toBe(0);
    expect(await Outbox.countDocuments({ workspaceId })).toBe(0);

    // It is one thing to decide: in the list of plans, in the count, and not in the list of single actions.
    expect((await request(app).get("/api/plans?status=pending_approval").set(authed(manager))).body.data).toHaveLength(1);
    expect((await request(app).get("/api/actions?status=pending_approval").set(authed(manager))).body.data).toHaveLength(0);
    expect((await request(app).get("/api/actions/stats").set(authed(manager))).body.data.pendingApprovals).toBe(1);
    expect((await request(app).get("/api/home").set(authed(manager))).body.data.waiting).toMatchObject({ count: 1, plans: [{ title: "Help Ananya", steps: 3 }] });

    const approved = await decide(res.body.data.planId, "approve");
    expect(approved.body.data).toMatchObject({ status: "done", approvedBy: "Karan Shah", canUndo: true });
    expect(await Outbox.countDocuments({ workspaceId })).toBe(1);
    expect((await booking("BK-1003")).discountPercent).toBe(10);
  });

  it("is refused as a whole when one step is not allowed, and nothing runs", async () => {
    const res = await send([move("BK-1003"), discount("BK-1003", 40)]);
    expect(res.body.data).toMatchObject({ status: "denied", steps: [{ status: "skipped" }, { status: "denied" }] });
    expect(res.body.data.reasons[0]).toContain("Step 2:");
    expect((await booking("BK-1003")).discountPercent).toBe(0);
  });

  it("adds the daily limit up across the steps, so a big refund cannot be split inside a plan", async () => {
    const tooMuch = await send(["BK-1002", "BK-1003", "BK-1004", "BK-1006", "BK-1007"].map(cancel)); // 22,300 in total; the cap is 20,000
    expect(tooMuch.body.data.status).toBe("denied");
    expect(tooMuch.body.data.reasons.join(" ")).toContain("over the limit of ₹20,000");
    expect(await refundsHeld()).toBe(0); // a refused plan holds nothing
    expect((await send(["BK-1002", "BK-1003", "BK-1004", "BK-1006"].map(cancel))).body.data.status).toBe("done");
    expect(await refundsHeld()).toBe(17400);
  });
});

describe("never half done", () => {
  it("puts the finished steps back in reverse order when a later step fails", async () => {
    const before = await booking("BK-1007");
    const undone: string[] = [];
    for (const key of ["booking.reschedule", "booking.cancel"]) {
      const original = actionRegistry[key].undo!;
      jest.spyOn(actionRegistry[key], "undo").mockImplementation(async (...args) => {
        undone.push(key);
        return original(...args);
      });
    }
    // The agent makes a mistake: it cancels the same booking twice.
    const res = await send([move("BK-1007"), cancel("BK-1007"), cancel("BK-1007"), discount("BK-1003")]);
    expect(res.body.data).toMatchObject({
      status: "rolled_back",
      steps: [{ status: "undone" }, { status: "undone" }, { status: "failed" }, { status: "skipped" }],
    });
    expect(res.body.data.problem).toContain("Step 3 did not work: Booking BK-1007 is already cancelled.");
    expect(undone).toEqual(["booking.cancel", "booking.reschedule"]);
    const after = await booking("BK-1007");
    expect([after.status, after.startsAt, after.refundAmount]).toEqual([before.status, before.startsAt, before.refundAmount]);
    expect(await refundsHeld()).toBe(0);
    expect((await auditTypes()).slice(-1)).toEqual(["plan_rolled_back"]);
  });

  it("asks for a person when something cannot be put back, and Undo can finish the job later", async () => {
    const spy = jest.spyOn(actionRegistry["booking.reschedule"], "undo").mockRejectedValueOnce(new Error("database is down"));
    const res = await send([move("BK-1007"), cancel("BK-1007"), cancel("BK-1007")]);
    expect(res.body.data.status).toBe("needs_attention");
    expect(res.body.data.problem).toContain("Step 1 could not be put back");
    expect((await booking("BK-1007")).status).toBe("confirmed"); // step 2 was still put back
    spy.mockRestore();
    expect((await decide(res.body.data.planId, "undo")).body.data).toMatchObject({ status: "undone", canUndo: false });
  });

  it("only takes a step that cannot be undone as the last step", async () => {
    const early = await send([email, move("BK-1003")]);
    expect(early.status).toBe(400);
    expect(early.body.message).toContain("must be the last step");
    expect((await send([move("BK-1003"), email, email])).status).toBe(400);
    expect(await ActionPlan.countDocuments()).toBe(0);
  });

  it("finishes the job after the server stopped in the middle", async () => {
    const waiting = (await send([move("BK-1003"), cancel("BK-1003"), email])).body.data.planId;
    const steps = await ActionRecord.find({ "plan.id": waiting }).sort({ "plan.step": 1 });
    // Step 1 was done and step 2 was running when the server stopped.
    const plan = { _id: new Types.ObjectId(waiting) };
    let answerLate: (result: Record<string, unknown>) => void = () => undefined;
    const started = new Promise<void>((markStarted) => {
      jest.spyOn(actionRegistry["booking.cancel"], "run").mockImplementationOnce(() => {
        markStarted();
        return new Promise((resolve) => (answerLate = resolve));
      });
    });
    const stuckApproval = decide(waiting, "approve").then((res) => res); // "then" sends it
    await started;
    expect((await ActionRecord.findById(steps[1]._id).lean())!.status).toBe("executing");
    const long = new Date(Date.now() + 11 * 60 * 1000);
    expect(await recoverInterruptedActions(long)).toBe(1);
    expect(await recoverInterruptedPlans(long)).toBe(1);

    const after = (await ActionPlan.findById(plan._id).lean())!;
    // Nobody can know whether step 2 happened, so a person is asked to look. Step 1 was put back, and no email went out.
    expect(after).toMatchObject({ status: "needs_attention", failedStep: 2 });
    expect((await ActionRecord.find({ "plan.id": waiting }).sort({ "plan.step": 1 }).lean()).map((step) => step.status)).toEqual(["undone", "failed", "skipped"]);
    expect(await Outbox.countDocuments({ workspaceId })).toBe(0);
    expect(await recoverInterruptedPlans(new Date(Date.now() + 22 * 60 * 1000))).toBe(0);

    // The stuck step answers after all. It is too late: the plan stays as the clean-up left it.
    // (Waiting for it here also closes the request, so the test run can end.)
    answerLate({ refund: 0 });
    await stuckApproval;
    expect((await ActionPlan.findById(plan._id).lean())!.status).toBe("needs_attention");
    expect((await ActionRecord.find({ "plan.id": waiting }).sort({ "plan.step": 1 }).lean()).map((step) => step.status)).toEqual(["undone", "failed", "skipped"]);
    expect(await Outbox.countDocuments({ workspaceId })).toBe(0);
  });
});

describe("people", () => {
  const waitingPlan = async (extra: object = {}) => (await send([move("BK-1003"), cancel("BK-1003"), email], extra)).body.data.planId as string;

  it("two managers approving together run it once", async () => {
    const id = await waitingPlan();
    const answers = await Promise.all([decide(id, "approve"), decide(id, "approve", admin), decide(id, "approve")]);
    expect(answers.map((answer) => answer.status).sort()).toEqual([200, 409, 409]);
    expect(await Outbox.countDocuments({ workspaceId })).toBe(1);
  });

  it("nobody approves a plan made for themselves, and a paused agent's plan does not run", async () => {
    const own = await waitingPlan({ onBehalfOf: "manager@acme.test" });
    expect((await decide(own, "approve")).status).toBe(403);
    const agents = (await request(app).get("/api/agents").set(authed(admin))).body.data;
    await request(app).post(`/api/agents/${agents.find((agent: { name: string }) => agent.name === "Support Copilot").id}/pause`).set(authed(admin));
    expect((await decide(own, "approve", admin)).status).toBe(409);
    expect((await send([move("BK-1003"), discount("BK-1003")])).status).toBe(403);
    expect((await decide(own, "reject", admin)).body.data.status).toBe("rejected");
  });

  it("a rejected or expired plan gives its daily-limit room back", async () => {
    const rejected = await waitingPlan();
    expect(await refundsHeld()).toBe(3900);
    expect((await decide(rejected, "reject")).body.data).toMatchObject({ status: "rejected", steps: [{ status: "rejected" }, { status: "rejected" }, { status: "rejected" }] });
    expect(await refundsHeld()).toBe(0);

    const late = await waitingPlan();
    await ActionPlan.updateOne({ _id: late }, { $set: { expiresAt: new Date(Date.now() - 1000) } });
    expect(await expireOverduePlans()).toBe(1);
    expect((await ActionPlan.findById(late).lean())!.status).toBe("expired");
    expect(await refundsHeld()).toBe(0);
    expect((await decide(late, "approve")).body.message).toContain("expired");
  });

  it("decides and undoes a plan only as a whole", async () => {
    const id = await waitingPlan();
    const steps = (await request(app).get(`/api/plans/${id}`).set(authed(manager))).body.data.steps;
    const alone = await request(app).post(`/api/actions/${steps[0].id}/approve`).set(authed(manager));
    expect(alone.status).toBe(409);
    expect(alone.body.message).toContain("one step of a plan");
    await decide(id, "approve");
    expect((await request(app).post(`/api/actions/${steps[0].id}/undo`).set(authed(manager))).status).toBe(409);

    const undone = await decide(id, "undo");
    // The email cannot be unsent, and the plan says so instead of hiding it.
    expect(undone.body.data).toMatchObject({ status: "undone", canUndo: false, steps: [{ status: "undone" }, { status: "undone" }, { status: "done", irreversible: true }] });
    expect((await booking("BK-1003")).status).toBe("confirmed");
    expect((await decide(id, "undo")).status).toBe(409);
  });

  it("keeps companies apart", async () => {
    const id = await waitingPlan();
    const globexManager = await login("manager@globex.test");
    expect((await request(app).get(`/api/plans/${id}`).set(authed(globexManager))).status).toBe(404);
    expect((await decide(id, "approve", globexManager)).status).toBe(404);
    expect((await request(app).get(`/api/agent/plans/${id}`).set("x-agent-key", globexKey)).status).toBe(404);
    expect((await send([cancel("BK-2001"), cancel("BK-1002")])).body.message).toContain("Step 1: Booking BK-2001 was not found.");
  });
});

describe("requests", () => {
  it("the same key twice is the same plan, and a reused key for another plan is refused", async () => {
    const steps = [move("BK-1003"), discount("BK-1003")];
    const extra = { idempotencyKey: "plan-same-key-1" };
    const answers = await Promise.all([send(steps, extra), send(steps, extra)]);
    expect(new Set(answers.map((answer) => answer.body.data.planId)).size).toBe(1);
    expect((await booking("BK-1003")).amount).toBe(3510);
    expect((await send([cancel("BK-1002"), cancel("BK-1004")], extra)).status).toBe(409);
  });

  it("works over MCP with the same checks", async () => {
    const call = (name: string, args: object) =>
      request(app)
        .post("/api/mcp")
        .set({ ...authed(agentKey), accept: "application/json, text/event-stream" })
        .send({ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name, arguments: args } });
    const sent = await call("submit_plan", { title: "Help Ananya", steps: [move("BK-1003"), email], onBehalfOf: "Ravi", idempotencyKey: "plan-mcp-1" });
    const plan = JSON.parse(sent.body.result.content[0].text);
    expect(plan).toMatchObject({ status: "pending_approval", message: expect.stringContaining("get_plan_status") });
    await decide(plan.planId, "approve");
    expect(JSON.parse((await call("get_plan_status", { planId: plan.planId })).body.result.content[0].text).status).toBe("done");
  });
});

describe("the amount a person approved", () => {
  it("does not run a single action when the amount changed while it waited", async () => {
    const ask = await request(app)
      .post("/api/agent/actions")
      .set("x-agent-key", agentKey)
      .send({ ...cancel("BK-1001"), onBehalfOf: "Ravi", idempotencyKey: "changed-amount-1" });
    await Booking.updateOne({ workspaceId, code: "BK-1001" }, { $set: { amount: 9900 } });
    const approved = await request(app).post(`/api/actions/${ask.body.data.actionId}/approve`).set(authed(manager));
    expect(approved.body.data).toMatchObject({ status: "failed", errorMessage: expect.stringContaining("it was ₹7,500 and is now ₹9,900") });
    expect(await booking("BK-1001")).toMatchObject({ status: "confirmed", refundAmount: 0 });
  });
});
