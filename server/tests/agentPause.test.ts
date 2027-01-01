import request from "supertest";
import { createApp } from "../src/app";
import { Agent } from "../src/models/agent.model";
import { AuditEvent } from "../src/models/auditEvent.model";
import { Booking } from "../src/models/demo.model";
import { DEMO_PASSWORD, seedDemoData } from "../src/services/demo/demo.service";
import { startTestDb, stopTestDb } from "./helpers/testDb";

// The emergency stop, through every door an agent can use.

const app = createApp();
let admin: string;
let manager: string;
let agentKey: string;
let agentId: string;
let keyNumber = 0;

const authed = (token: string) => ({ authorization: `Bearer ${token}` });
const login = async (email: string) => (await request(app).post("/api/auth/login").send({ email, password: DEMO_PASSWORD })).body.data.token as string;
const press = (verb: "pause" | "resume", token = admin, id = agentId) => request(app).post(`/api/agents/${id}/${verb}`).set(authed(token));
const ask = (bookingCode: string, idempotencyKey = `pause-test-${++keyNumber}`) =>
  request(app)
    .post("/api/agent/actions")
    .set("x-agent-key", agentKey)
    .send({ action: "booking.cancel", params: { bookingCode }, onBehalfOf: "Ravi (support team)", idempotencyKey });
const statusOf = async (code: string) => (await Booking.findOne({ code }).lean())!.status;
const me = async () => (await request(app).get("/api/agents").set(authed(admin))).body.data.find((agent: { id: string }) => agent.id === agentId);

beforeAll(startTestDb);
afterAll(stopTestDb);
beforeEach(async () => {
  const seeded = await seedDemoData();
  const agent = seeded.agentKeys.find((key) => key.agentName === "Support Copilot")!;
  agentKey = agent.apiKey;
  agentId = agent.agentId;
  [admin, manager] = [await login("admin@acme.test"), await login("manager@acme.test")];
});

it("stops the agent on its very next request, and lets it work again after Resume", async () => {
  expect((await ask("BK-1002")).body.data.status).toBe("done");
  const paused = await press("pause");
  expect(paused.status).toBe(200);
  expect(paused.body.data).toMatchObject({ active: false, pausedBy: "Meera Nair", blockedWhilePaused: 0 });

  const refused = await ask("BK-1003");
  expect(refused.status).toBe(403);
  expect(refused.body.message).toContain("Support Copilot is paused");
  expect(await statusOf("BK-1003")).toBe("confirmed");

  expect((await press("resume")).body.data).toMatchObject({ active: true, pausedBy: "", blockedWhilePaused: 0 });
  expect((await ask("BK-1003")).body.data.status).toBe("done");
});

it("also stops it over MCP", async () => {
  await press("pause");
  const res = await request(app)
    .post("/api/mcp")
    .set({ ...authed(agentKey), accept: "application/json, text/event-stream" })
    .send({
      jsonrpc: "2.0",
      id: 1,
      method: "tools/call",
      params: { name: "booking_cancel", arguments: { bookingCode: "BK-1002", onBehalfOf: "Ravi", idempotencyKey: "pause-mcp-1" } },
    });
  expect(res.body.result.isError).toBe(true);
  expect(res.body.result.content[0].text).toContain("is paused");
  expect(await statusOf("BK-1002")).toBe("confirmed");
});

it("its waiting requests cannot be approved while paused, can be rejected, and still wait after Resume", async () => {
  const waiting = (await ask("BK-1001")).body.data.actionId;
  const discount = await request(app)
    .post("/api/agent/actions")
    .set("x-agent-key", agentKey)
    .send({ action: "booking.applyDiscount", params: { bookingCode: "BK-1003", percent: 20 }, onBehalfOf: "Ravi", idempotencyKey: "pause-discount-1" });
  const other = discount.body.data.actionId;
  await press("pause");
  const approve = () => request(app).post(`/api/actions/${waiting}/approve`).set(authed(manager));
  const blocked = await approve();
  expect(blocked.status).toBe(409);
  expect(blocked.body.message).toContain("is paused");
  expect(await statusOf("BK-1001")).toBe("confirmed");
  expect((await request(app).post(`/api/actions/${other}/reject`).set(authed(manager)).send({})).body.data.status).toBe("rejected");

  await press("resume");
  expect((await approve()).body.data.status).toBe("done");
});

it("can still read, and a retry of a finished request still gets its first answer", async () => {
  const first = await ask("BK-1002", "pause-retry-1");
  await press("pause");
  expect((await ask("BK-1002", "pause-retry-1")).body.data).toMatchObject({ actionId: first.body.data.actionId, status: "done" });
  const read = await request(app).get(`/api/agent/actions/${first.body.data.actionId}`).set("x-agent-key", agentKey);
  expect(read.status).toBe(200);
});

it("counts every attempt but writes one audit entry, and a double click is recorded once", async () => {
  await Promise.all([press("pause"), press("pause")]);
  await Promise.all(["BK-1002", "BK-1003", "BK-1004"].map((code) => ask(code)));
  expect((await me()).blockedWhilePaused).toBe(3);
  await press("resume");
  await press("resume");
  const count = (type: string) => AuditEvent.countDocuments({ type });
  expect([await count("agent_paused"), await count("agent_blocked"), await count("agent_resumed")]).toEqual([1, 1, 1]);
  expect((await AuditEvent.findOne({ type: "agent_resumed" }).lean())!.summary).toContain("3 times");
  expect((await request(app).get("/api/audit/verify").set(authed(admin))).body.data.ok).toBe(true);
});

it("pauses only that agent, and only its own company's admin can do it", async () => {
  expect((await press("pause", manager)).status).toBe(403);
  const foreign = await Agent.findOne({ name: "Globex Assistant" }).lean();
  expect((await press("pause", admin, String(foreign!._id))).status).toBe(404);
  expect((await press("pause", admin, "nonsense")).status).toBe(404);

  await press("pause");
  const playground = await request(app)
    .post("/api/demo/playground/act")
    .set(authed(manager))
    .send({ action: "booking.cancel", params: { bookingCode: "BK-1002" }, onBehalfOf: "Ravi" });
  expect(playground.body.data.status).toBe("done");
});
