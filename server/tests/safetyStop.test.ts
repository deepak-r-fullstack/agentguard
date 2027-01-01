import request from "supertest";
import { Types } from "mongoose";
import { createApp } from "../src/app";
import { env } from "../src/config/env";
import { ActionRecord } from "../src/models/actionRecord.model";
import { AuditEvent } from "../src/models/auditEvent.model";
import { Workspace } from "../src/models/workspace.model";
import { DEMO_PASSWORD, seedDemoData } from "../src/services/demo/demo.service";
import { startTestDb, stopTestDb } from "./helpers/testDb";

// The safety stop: an agent that behaves strangely is paused without waiting for a person.

const app = createApp();
let admin: string;
let manager: string;
let agentKey: string;
let agentId: string;
let workspaceId: Types.ObjectId;
let keyNumber = 0;

const authed = (token: string) => ({ authorization: `Bearer ${token}` });
const login = async (email: string) => (await request(app).post("/api/auth/login").send({ email, password: DEMO_PASSWORD })).body.data.token as string;
const ask = (action: string, params: object) =>
  request(app).post("/api/agent/actions").set("x-agent-key", agentKey).send({ action, params, onBehalfOf: "Ravi", idempotencyKey: `safety-stop-${++keyNumber}` });
const refused = () => ask("booking.applyDiscount", { bookingCode: "BK-1005", percent: 40 });
const turnOn = (settings: object = {}, token = admin) =>
  request(app).put("/api/settings/safety-stop").set(authed(token)).send({ enabled: true, maxRefusals: 3, maxRequests: 60, ...settings });
const me = async () => (await request(app).get("/api/agents").set(authed(admin))).body.data.find((agent: { id: string }) => agent.id === agentId);

beforeAll(startTestDb);
afterAll(stopTestDb);
beforeEach(async () => {
  const seeded = await seedDemoData();
  const agent = seeded.agentKeys.find((key) => key.agentName === "Support Copilot")!;
  [agentKey, agentId] = [agent.apiKey, agent.agentId];
  workspaceId = new Types.ObjectId(seeded.workspaces.find((workspace) => workspace.name === "Acme Travels")!.workspaceId);
  [admin, manager] = [await login("admin@acme.test"), await login("manager@acme.test")];
});

it("is off until an admin turns it on", async () => {
  expect((await request(app).get("/api/settings/safety-stop").set(authed(manager))).body.data).toEqual({ enabled: false, maxRefusals: 5, maxRequests: 60 });
  for (let i = 0; i < 6; i++) await refused();
  expect((await me()).active).toBe(true);
  expect((await turnOn({}, manager)).status).toBe(403);
  expect((await turnOn({ maxRefusals: 1 })).status).toBe(400);
});

it("pauses an agent the rules keep refusing, says why, and counts again only after Resume", async () => {
  await turnOn();
  await refused();
  await ask("database.deleteEverything", {}); // not a registered action: counts as a refusal too
  expect((await me()).active).toBe(true);
  expect((await refused()).body.data.status).toBe("denied"); // the third one gets its ordinary answer

  expect(await me()).toMatchObject({ active: false, pausedBy: "Safety stop", pausedReason: "The rules refused 3 of its requests in 10 minutes." });
  const next = await ask("booking.cancel", { bookingCode: "BK-1002" });
  expect(next.status).toBe(403);
  expect(next.body.message).toContain("was paused by the safety stop");
  const entry = await AuditEvent.findOne({ workspaceId, type: "agent_paused" }).lean();
  expect(entry).toMatchObject({ actor: { type: "system", name: "Safety stop" }, summary: expect.stringContaining("refused 3 of its requests") });

  await request(app).post(`/api/agents/${agentId}/resume`).set(authed(admin));
  expect(await me()).toMatchObject({ active: true, pausedReason: "" });
  await refused();
  expect((await me()).active).toBe(true); // old refusals are not counted again
});

it("pauses an agent in a loop before the next request does anything", async () => {
  await turnOn({ maxRequests: 5 });
  for (const code of ["BK-1001", "BK-1002", "BK-1003", "BK-1004", "BK-1006"]) await ask("booking.cancel", { bookingCode: code });
  const next = await ask("booking.applyDiscount", { bookingCode: "BK-1007", percent: 5 });
  expect(next.status).toBe(403);
  expect(await ActionRecord.countDocuments({ workspaceId })).toBe(5);
  expect((await me()).pausedReason).toBe("It sent 5 requests in 10 minutes.");
});

it("ignores old requests and other agents", async () => {
  await turnOn();
  await refused();
  await refused();
  await ActionRecord.updateMany({ workspaceId }, { $set: { createdAt: new Date(Date.now() - 11 * 60 * 1000) } }, { timestamps: false, overwriteImmutable: true });
  await refused();
  expect((await me()).active).toBe(true);
});

it("tells Slack when it stops an agent", async () => {
  const messages: string[] = [];
  const saved = [env.SLACK_BOT_TOKEN, env.SLACK_SIGNING_SECRET];
  Object.assign(env, { SLACK_BOT_TOKEN: "xoxb-test", SLACK_SIGNING_SECRET: "secret" });
  const fetchSpy = jest.spyOn(global, "fetch").mockImplementation(async (_url, init) => {
    messages.push((init!.body as URLSearchParams).get("text") || "");
    return new Response(JSON.stringify({ ok: true, ts: "1.1" }));
  });
  try {
    await Workspace.updateOne({ _id: workspaceId }, { $set: { slackChannelId: "C0123456789" } });
    await turnOn();
    for (let i = 0; i < 3; i++) await refused();
    for (let i = 0; i < 50 && messages.length === 0; i++) await new Promise((resolve) => setTimeout(resolve, 20));
    expect(messages).toEqual([expect.stringContaining("The safety stop paused *Support Copilot*")]);
  } finally {
    fetchSpy.mockRestore();
    Object.assign(env, { SLACK_BOT_TOKEN: saved[0], SLACK_SIGNING_SECRET: saved[1] });
  }
});
