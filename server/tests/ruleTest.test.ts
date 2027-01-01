import { Types } from "mongoose";
import request from "supertest";
import { createApp } from "../src/app";
import { ActionRecord } from "../src/models/actionRecord.model";
import { AuditEvent } from "../src/models/auditEvent.model";
import { Policy } from "../src/models/policy.model";
import { UsageCounter } from "../src/models/usageCounter.model";
import { Workspace } from "../src/models/workspace.model";
import { DEMO_PASSWORD, seedDemoData } from "../src/services/demo/demo.service";
import { PolicyRule } from "../src/services/policy/policyEngine";
import { compareRules, PastRequest } from "../src/services/policy/ruleTest.service";
import { startTestDb, stopTestDb } from "./helpers/testDb";

// "Test this rule": past requests, decided with and without the rule.

const agentId = new Types.ObjectId();
const past = (amount: number, extra: Partial<PastRequest> = {}): PastRequest =>
  ({
    _id: new Types.ObjectId(),
    action: "booking.cancel",
    agentId,
    agentName: "Support Copilot",
    onBehalfOf: "Ravi",
    params: { bookingCode: "BK-1" },
    facts: { amount },
    summary: `Refund ${amount}`,
    status: "done",
    createdAt: new Date("2026-12-20T10:00:00Z"),
    ...extra,
  }) as PastRequest;
const rule = (extra: Partial<PolicyRule>): PolicyRule => ({ id: "r", name: "Rule", action: "booking.cancel", effect: "allow", conditions: [], enabled: true, ...extra });
const draft = (extra: Partial<PolicyRule>) => rule({ id: "draft", ...extra });
const over = (value: number) => [{ field: "facts.amount", op: "gt" as const, value }];
const allowAll = rule({ id: "allow-all" });

describe("comparing (pure)", () => {
  it("counts what would change, newest first", () => {
    const result = compareRules([past(1000), past(3000), past(4000)], [allowAll], draft({ effect: "require_approval", conditions: over(2000) }));
    expect(result).toMatchObject({ checked: 3, matched: 2, changed: 2 });
    expect(result.outcomes).toEqual({ before: { allow: 3, require_approval: 0, deny: 0 }, after: { allow: 1, require_approval: 2, deny: 0 } });
    expect(result.examples.map((example) => example.summary)).toEqual(["Refund 4000", "Refund 3000"]);
  });

  it("says a rule matched but changed nothing when a stricter rule already decides", () => {
    const result = compareRules([past(1000)], [rule({ id: "deny", effect: "deny" })], draft({ effect: "allow" }));
    expect(result).toMatchObject({ matched: 1, changed: 0 });
  });

  it("replaces the saved version of a rule being edited", () => {
    const saved = rule({ id: "saved", effect: "require_approval", conditions: over(1000) });
    const result = compareRules([past(2000)], [allowAll, saved], draft({ effect: "require_approval", conditions: over(5000) }), "saved");
    expect(result.examples[0]).toMatchObject({ before: "require_approval", after: "allow" });
  });

  it("adds up daily limits per day and per agent, and skips requests that gave their room back", () => {
    const limit = draft({ effect: "deny", dailyLimit: { scope: "agent", sumField: "facts.amount", max: 5000 } });
    const nextDay = { createdAt: new Date("2026-12-21T10:00:00Z") };
    const decisions = (requests: PastRequest[]) => compareRules(requests, [allowAll], limit).changed;
    expect(decisions([past(3000), past(3000)])).toBe(1);
    expect(decisions([past(3000), past(3000, nextDay)])).toBe(0);
    expect(decisions([past(3000), past(3000, { agentId: new Types.ObjectId() })])).toBe(0);
    expect(decisions([past(3000, { status: "undone" }), past(3000)])).toBe(0);
    // The refused one holds no room, so the small one after it still fits.
    expect(decisions([past(3000), past(4000), past(1000)])).toBe(1);
  });

  it("never shows an action that cannot be undone as running alone", () => {
    const email = past(0, { action: "notification.sendEmail", facts: {} });
    expect(compareRules([email], [], draft({ action: "notification.sendEmail", effect: "allow" })).outcomes.after.require_approval).toBe(1);
  });
});

describe("over HTTP", () => {
  const app = createApp();
  let admin: string;
  const authed = (token: string) => ({ authorization: `Bearer ${token}` });
  const login = async (email: string) => (await request(app).post("/api/auth/login").send({ email, password: DEMO_PASSWORD })).body.data.token as string;
  const test = (body: object, token = admin) => request(app).post("/api/policies/test").set(authed(token)).send(body);
  const policy = { name: "Refunds over 4,000", action: "booking.cancel", effect: "require_approval", conditions: over(4000), dailyLimit: null };

  beforeAll(startTestDb);
  afterAll(stopTestDb);
  beforeEach(async () => {
    await seedDemoData();
    admin = await login("admin@acme.test");
    for (const bookingCode of ["BK-1002", "BK-1003", "BK-1001"]) {
      await request(app).post("/api/demo/playground/act").set(authed(admin)).send({ action: "booking.cancel", params: { bookingCode }, onBehalfOf: "Ravi" });
    }
  });

  it("gives the answer and changes nothing at all", async () => {
    const snapshot = async () =>
      JSON.stringify(await Promise.all([ActionRecord.find().lean(), AuditEvent.find().lean(), Policy.find().lean(), UsageCounter.find().lean()]));
    const before = await snapshot();
    const res = await test({ policy });
    expect(res.status).toBe(200);
    // 4,500 would now wait; 3,900 still runs alone; 7,500 already waited.
    expect(res.body.data).toMatchObject({ days: 7, checked: 3, matched: 2, changed: 1, limited: false });
    expect(res.body.data.examples[0]).toMatchObject({ before: "allow", after: "require_approval" });
    expect(await snapshot()).toBe(before);
  });

  it("only looks at the chosen days and the person's own company", async () => {
    const acme = await Workspace.findOne({ slug: "acme-travels" }).lean();
    await ActionRecord.updateOne({ workspaceId: acme!._id, "facts.amount": 4500 }, { $set: { createdAt: new Date(Date.now() - 20 * 86400000) } }, { timestamps: false, strict: false, overwriteImmutable: true } as object);
    expect((await test({ policy })).body.data.checked).toBe(2);
    expect((await test({ policy, days: 30 })).body.data.checked).toBe(3);

    await ActionRecord.updateMany({}, { $set: { workspaceId: new Types.ObjectId() } });
    expect((await test({ policy, days: 30 })).body.data).toMatchObject({ checked: 0, changed: 0 });
  });

  it("is for admins, and refuses bad rules and unknown or foreign rule ids", async () => {
    expect((await test({ policy }, await login("manager@acme.test"))).status).toBe(403);
    expect((await test({ policy: { ...policy, conditions: [{ field: "facts.nope", op: "gt", value: 1 }] } })).status).toBe(400);
    const foreign = await Policy.findOne({ name: "Cancellations are automatic" }).lean();
    expect((await test({ policy, policyId: String(foreign!._id) })).status).toBe(404);
  });
});
