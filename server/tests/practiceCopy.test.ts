import crypto from "crypto";
import request from "supertest";
import { createApp } from "../src/app";
import { env } from "../src/config/env";
import { ActionRecord } from "../src/models/actionRecord.model";
import { Agent } from "../src/models/agent.model";
import { AuditEvent } from "../src/models/auditEvent.model";
import { Booking, Customer } from "../src/models/demo.model";
import { Policy } from "../src/models/policy.model";
import { User } from "../src/models/user.model";
import { Workspace } from "../src/models/workspace.model";
import { DEMO_PASSWORD, seedDemoData } from "../src/services/demo/demo.service";
import { deleteExpiredPracticeCopies } from "../src/services/demo/practiceCopy.service";
import { startTestDb, stopTestDb } from "./helpers/testDb";

// Each demo visitor gets their own copy of the demo company, through the real HTTP API.

const app = createApp();
const visitor = () => crypto.randomUUID();
const open = (body: Record<string, unknown>) => request(app).post("/api/demo/session").send(body);
const authed = (token: string) => ({ authorization: `Bearer ${token}` });

async function enter(visitorId: string, email = "manager@acme.test", actionId?: string) {
  const res = await open({ email, visitorId, actionId });
  expect(res.status).toBe(200);
  return res.body.data as { token: string; user: { id: string; name: string; email: string; workspaceId: string; practiceCopy: boolean } };
}

const get = (token: string, path: string) => request(app).get(`/api${path}`).set(authed(token));
const post = (token: string, path: string, body: object = {}) => request(app).post(`/api${path}`).set(authed(token)).send(body);
const cancel = (token: string, bookingCode: string) =>
  post(token, "/demo/playground/act", { action: "booking.cancel", params: { bookingCode }, onBehalfOf: "Ravi (support team)" });

beforeAll(startTestDb);
afterAll(stopTestDb);
beforeEach(async () => {
  await Promise.all([Workspace, User, Agent, Booking, Customer, Policy, ActionRecord, AuditEvent].map((model) => (model as typeof User).deleteMany({})));
  await seedDemoData();
});

it("one visitor's cancelled booking, used-up limit and changed rules never reach another visitor", async () => {
  const [a, b] = await Promise.all([enter(visitor()), enter(visitor())]);
  expect(a.user.workspaceId).not.toBe(b.user.workspaceId);
  expect(a.user).toMatchObject({ name: "Karan Shah", practiceCopy: true });

  // Uses up the whole daily refund limit: the fifth one is blocked.
  const statuses = [];
  for (const code of ["BK-1002", "BK-1003", "BK-1004", "BK-1006", "BK-1007"]) statuses.push((await cancel(a.token, code)).body.data.status);
  expect(statuses).toEqual(["done", "done", "done", "done", "denied"]);
  await Policy.deleteMany({ workspaceId: a.user.workspaceId });

  expect((await cancel(b.token, "BK-1002")).body.data.status).toBe("done");
  expect((await get(b.token, "/policies")).body.data).toHaveLength(6);

  // And the main demo company is untouched.
  const main = await Workspace.findOne({ slug: "acme-travels" }).lean();
  expect(await Booking.countDocuments({ workspaceId: main!._id, status: "cancelled" })).toBe(0);
  expect(await ActionRecord.countDocuments({ workspaceId: main!._id })).toBe(0);
});

it("the same visitor comes back to the same company, as any of the demo people", async () => {
  const id = visitor();
  const manager = await enter(id);
  await cancel(manager.token, "BK-1002");
  const admin = await enter(id, "admin@acme.test");
  expect(admin.user.workspaceId).toBe(manager.user.workspaceId);
  const company = await get(admin.token, "/demo/company");
  expect(company.body.data.bookings.find((booking: { code: string }) => booking.code === "BK-1002").status).toBe("cancelled");
});

it("simultaneous clicks make one copy and leave nothing behind", async () => {
  const id = visitor();
  const sessions = await Promise.all(Array.from({ length: 4 }, () => enter(id)));
  expect(new Set(sessions.map((session) => session.user.workspaceId)).size).toBe(1);
  const workspaces = (await Workspace.find().lean()).map((workspace) => workspace._id);
  for (const count of [
    await User.countDocuments({ workspaceId: { $nin: workspaces } }),
    await Booking.countDocuments({ workspaceId: { $nin: workspaces } }),
    await ActionRecord.countDocuments({ workspaceId: { $nin: workspaces } }),
    await AuditEvent.countDocuments({ workspaceId: { $nin: workspaces } }),
  ])
    expect(count).toBe(0);
});

it("starts with a week of sample history that is consistent: verified audit log, no use of today's limit, and real Undo", async () => {
  const { token } = await enter(visitor());
  const actions = (await get(token, "/actions")).body.data as { id: string; status: string; canUndo: boolean; params: { bookingCode: string } }[];
  expect(actions).toHaveLength(12);
  const countOf = (status: string) => actions.filter((action) => action.status === status).length;
  expect([countOf("done"), countOf("denied"), countOf("rejected")]).toEqual([10, 1, 1]);
  expect((await get(token, "/audit/verify")).body.data).toMatchObject({ ok: true, legacyEvents: 0 });

  const before = (await get(token, "/demo/company")).body.data.bookings as { code: string; status: string; discountPercent: number }[];
  for (const action of actions.filter((item) => item.canUndo)) {
    expect((await post(token, `/actions/${action.id}/undo`)).body.data.status).toBe("undone");
  }
  const after = (await get(token, "/demo/company")).body.data.bookings as typeof before;
  expect(before.filter((booking) => booking.status === "cancelled")).toHaveLength(7);
  expect(after.every((booking) => booking.status === "confirmed" && booking.discountPercent === 0)).toBe(true);
  expect((await get(token, "/audit/verify")).body.data.ok).toBe(true);
});

it("a manager can start over in their own copy, but still cannot reset the shared company", async () => {
  const { token, user } = await enter(visitor());
  await cancel(token, "BK-1002");
  await Agent.updateMany({ workspaceId: user.workspaceId }, { $set: { active: false } });
  expect((await post(token, "/demo/reset")).status).toBe(200);
  expect((await cancel(token, "BK-1002")).body.data.status).toBe("done");
  expect((await get(token, "/actions")).body.data).toHaveLength(13);
  expect((await get(token, "/audit/verify")).body.data.ok).toBe(true);

  const shared = await request(app).post("/api/auth/login").send({ email: "manager@acme.test", password: DEMO_PASSWORD });
  expect(shared.body.data.user.practiceCopy).toBe(false);
  expect((await post(shared.body.data.token, "/demo/reset")).status).toBe(403);
});

it("the guided demo works in a copy, and its recording link opens the right company for any visitor", async () => {
  const mine = await enter(visitor());
  const { bookingCode } = (await post(mine.token, "/demo/walkthrough")).body.data;
  const action = (await post(mine.token, "/demo/walkthrough/request", { bookingCode })).body.data;
  expect(action.status).toBe("pending_approval");

  const friend = await enter(visitor(), "manager@acme.test", action.id);
  expect(friend.user.workspaceId).toBe(mine.user.workspaceId);

  // Any other action in a copy stays private: the visitor lands in their own company.
  const ordinary = (await cancel(mine.token, "BK-1002")).body.data;
  const stranger = await enter(visitor(), "manager@acme.test", ordinary.id);
  expect(stranger.user.workspaceId).not.toBe(mine.user.workspaceId);
  expect((await get(stranger.token, `/actions/${ordinary.id}`)).status).toBe(404);
});

it("a link to an action in the main demo company opens the main demo company", async () => {
  const shared = await request(app).post("/api/auth/login").send({ email: "manager@acme.test", password: DEMO_PASSWORD });
  const action = (await cancel(shared.body.data.token, "BK-1002")).body.data;
  const session = await enter(visitor(), "manager@acme.test", action.id);
  expect(session.user.workspaceId).toBe(shared.body.data.user.workspaceId);
});

it("people in a copy have no password", async () => {
  const { user } = await enter(visitor());
  for (const password of [DEMO_PASSWORD, "practice-copy-has-no-password"]) {
    expect((await request(app).post("/api/auth/login").send({ email: user.email, password })).status).toBe(401);
  }
});

it("deletes expired copies completely, keeps live ones, and gives a late visitor a fresh one", async () => {
  const [lateId, oldId] = [visitor(), visitor()];
  const [late, old, live] = [await enter(lateId), await enter(oldId), await enter(visitor())];
  const expired = [late.user.workspaceId, old.user.workspaceId];
  await Workspace.updateMany({ _id: { $in: expired } }, { $set: { demoExpiresAt: new Date(Date.now() - 1000) } });

  // Back before the clean-up job ran.
  const again = await enter(lateId);
  expect(again.user.workspaceId).not.toBe(late.user.workspaceId);

  expect(await deleteExpiredPracticeCopies()).toBe(1);
  for (const count of [
    await Workspace.countDocuments({ _id: { $in: expired } }),
    await User.countDocuments({ workspaceId: { $in: expired } }),
    await Agent.countDocuments({ workspaceId: { $in: expired } }),
    await Customer.countDocuments({ workspaceId: { $in: expired } }),
    await Policy.countDocuments({ workspaceId: { $in: expired } }),
    await ActionRecord.countDocuments({ workspaceId: { $in: expired } }),
    await AuditEvent.countDocuments({ workspaceId: { $in: expired } }),
  ])
    expect(count).toBe(0);
  expect((await get(live.token, "/actions")).body.data).toHaveLength(12);
  expect((await get(late.token, "/actions")).status).toBe(401);
  expect(await Workspace.countDocuments({ demoOf: { $exists: false } })).toBe(3);
});

it("shares the main company when there are too many copies", async () => {
  await Workspace.insertMany(
    Array.from({ length: 300 }, (_, i) => ({ name: "Full", slug: `full-${i}`, demoOf: "acme-travels", demoExpiresAt: new Date(Date.now() + 60000) }))
  );
  const { user } = await enter(visitor());
  expect(user).toMatchObject({ practiceCopy: false, email: "manager@acme.test" });
});

it("accepts only Acme's demo people and a proper visitor id, and only in demo mode", async () => {
  expect((await open({ email: "manager@sunrise.test", visitorId: visitor() })).status).toBe(400);
  expect((await open({ email: "manager@acme.test", visitorId: "1" })).status).toBe(400);
  env.DEMO_MODE = false;
  try {
    expect((await open({ email: "manager@acme.test", visitorId: visitor() })).status).toBe(404);
  } finally {
    env.DEMO_MODE = true;
  }
});
