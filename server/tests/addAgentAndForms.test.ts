import request from "supertest";
import { z } from "zod";
import { createApp } from "../src/app";
import { MAX_AGENTS } from "../src/constants";
import { Agent } from "../src/models/agent.model";
import { AuditEvent } from "../src/models/auditEvent.model";
import { actionRegistry } from "../src/services/actions/actionRegistry";
import { DEMO_PASSWORD, seedDemoData } from "../src/services/demo/demo.service";
import { startTestDb, stopTestDb } from "./helpers/testDb";

const app = createApp();
let admin: string;
let manager: string;

const authed = (token: string) => ({ authorization: `Bearer ${token}` });
const login = async (email: string) => (await request(app).post("/api/auth/login").send({ email, password: DEMO_PASSWORD })).body.data.token as string;
const add = (body: object, token = admin) => request(app).post("/api/agents").set(authed(token)).send(body);

beforeAll(startTestDb);
afterAll(stopTestDb);
beforeEach(async () => {
  await seedDemoData();
  [admin, manager] = [await login("admin@acme.test"), await login("manager@acme.test")];
});

describe("Add agent", () => {
  it("gives a key that works at once, under the company's rules, and stores only its hash", async () => {
    const res = await add({ name: " Chat Bot ", description: "Answers chats" });
    expect(res.status).toBe(201);
    const { agent, apiKey } = res.body.data;
    expect(agent).toMatchObject({ name: "Chat Bot", description: "Answers chats", active: true });
    expect(apiKey).toMatch(/^agk_[a-f0-9]{48}$/);
    expect(JSON.stringify(await Agent.findById(agent.id).select("+apiKeyHash").lean())).not.toContain(apiKey);
    expect((await request(app).get("/api/agents").set(authed(admin))).text).not.toContain(apiKey);

    // The first test shown on the Agents page: it reads the list of actions and changes nothing.
    expect((await request(app).get("/api/agent/catalog").set("x-agent-key", apiKey)).status).toBe(200);
    const asked = await request(app)
      .post("/api/agent/actions")
      .set("x-agent-key", apiKey)
      .send({ action: "booking.cancel", params: { bookingCode: "BK-1001" }, onBehalfOf: "Ravi", idempotencyKey: "new-agent-1" });
    expect(asked.body.data.status).toBe("pending_approval");
  });

  it("writes one audit entry without the key, and a demo reset keeps both the agent and the entry", async () => {
    const { apiKey } = (await add({ name: "Chat Bot" })).body.data;
    await request(app).post("/api/demo/reset").set(authed(admin));
    const entries = await AuditEvent.find({ type: "agent_added" }).lean();
    expect(entries).toHaveLength(1);
    expect(entries[0].summary).toBe("Added the agent Chat Bot");
    expect(JSON.stringify(entries)).not.toContain(apiKey);
    expect((await request(app).get("/api/agent/catalog").set("x-agent-key", apiKey)).status).toBe(200);
    expect((await request(app).get("/api/audit/verify").set(authed(admin))).body.data.ok).toBe(true);
  });

  it("keeps names unique in a company, also for a double click, but not across companies", async () => {
    const twice = await Promise.all([add({ name: "Chat Bot" }), add({ name: "chat bot" })]);
    expect(twice.map((res) => res.status).sort()).toEqual([201, 409]);
    expect((await add({ name: "Globex Assistant" })).status).toBe(201);
  });

  it("is for admins, needs a name, and stops at the limit", async () => {
    expect((await add({ name: "Chat Bot" }, manager)).status).toBe(403);
    expect((await request(app).post("/api/agents").send({ name: "Chat Bot" })).status).toBe(401);
    expect((await add({ name: " " })).status).toBe(400);
    const { workspaceId } = (await Agent.findOne({ name: "Support Copilot" }).lean())!;
    const have = await Agent.countDocuments({ workspaceId });
    await Agent.insertMany(Array.from({ length: MAX_AGENTS - have }, (_, i) => ({ workspaceId, name: `Filler ${i}`, apiKeyHash: `hash-${i}`, apiKeyPreview: "agk_" })));
    const full = await add({ name: "One too many" });
    expect(full.status).toBe(409);
    expect(full.body.message).toContain(`up to ${MAX_AGENTS} agents`);
  });
});

describe("Form boxes", () => {
  // If someone adds a param to an action and forgets its box, the form could never send a valid request.
  it.each(Object.values(actionRegistry).map((action) => [action.key, action] as const))("%s has one box for every param", (_key, action) => {
    const params = Object.keys((action.paramsSchema as unknown as z.ZodObject<z.ZodRawShape>).shape);
    expect(action.inputFields.map((field) => field.name).sort()).toEqual(params.sort());
  });

  it("reach the browser with the catalog", async () => {
    const { actions } = (await request(app).get("/api/policies/catalog").set(authed(manager))).body.data;
    expect(actions.find((action: { key: string }) => action.key === "booking.applyDiscount").inputFields).toEqual([
      { name: "bookingCode", label: "Booking", type: "booking" },
      { name: "percent", label: "Discount (%)", type: "number", min: 1, max: 100 },
    ]);
  });
});
