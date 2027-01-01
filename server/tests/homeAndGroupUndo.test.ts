import { Types } from "mongoose";
import request from "supertest";
import { createApp } from "../src/app";
import { ActionRecord } from "../src/models/actionRecord.model";
import { AuditEvent } from "../src/models/auditEvent.model";
import { Booking } from "../src/models/demo.model";
import { DEMO_PASSWORD, seedDemoData } from "../src/services/demo/demo.service";
import { startTestDb, stopTestDb } from "./helpers/testDb";

// The Home page and undoing several actions together, through the real HTTP API.

const app = createApp();
let manager: string;

const authed = (token: string) => ({ authorization: `Bearer ${token}` });
const login = async (email: string) => (await request(app).post("/api/auth/login").send({ email, password: DEMO_PASSWORD })).body.data.token as string;
async function act(action: string, params: object) {
  const res = await request(app).post("/api/demo/playground/act").set(authed(manager)).send({ action, params, onBehalfOf: "Ravi" });
  expect(res.status).toBe(200);
  return res.body.data as { id: string; status: string };
}
const cancel = (bookingCode: string) => act("booking.cancel", { bookingCode });
const undoGroup = (actionIds: string[], token = manager) => request(app).post("/api/actions/undo-group").set(authed(token)).send({ actionIds });
const home = (token = manager, query = {}) => request(app).get("/api/home").query(query).set(authed(token));
const booking = async (code: string) => (await Booking.findOne({ code }).lean())!;

beforeAll(startTestDb);
afterAll(stopTestDb);
beforeEach(async () => {
  await seedDemoData();
  manager = await login("manager@acme.test");
});

describe("undo several actions together", () => {
  it("puts all of them back, each with its own audit entry and one for the group", async () => {
    const ids = [(await cancel("BK-1002")).id, (await cancel("BK-1003")).id, (await act("booking.applyDiscount", { bookingCode: "BK-1004", percent: 10 })).id];
    const res = await undoGroup(ids);
    expect(res.body.data).toMatchObject({ undone: 3, notUndone: 0 });
    expect([(await booking("BK-1002")).status, (await booking("BK-1003")).status, (await booking("BK-1004")).amount]).toEqual(["confirmed", "confirmed", 4800]);
    expect(await AuditEvent.countDocuments({ type: "action_undone" })).toBe(3);
    expect((await AuditEvent.findOne({ type: "group_undone" }).lean())!.summary).toBe("Undid 3 of 3 selected actions together");
  });

  it("undoes the newest first, so two changes to the same booking both come back whatever order was sent", async () => {
    const before = await booking("BK-1002");
    const date = (days: number) => new Date(Date.now() + days * 86400000).toISOString().slice(0, 10);
    const first = await act("booking.reschedule", { bookingCode: "BK-1002", newStartDate: date(40) });
    const second = await act("booking.reschedule", { bookingCode: "BK-1002", newStartDate: date(50) });
    expect((await undoGroup([first.id, second.id])).body.data.undone).toBe(2);
    expect((await booking("BK-1002")).startsAt).toEqual(before.startsAt);
  });

  it("says which ones could not be undone and why, without stopping the others", async () => {
    const good = await cancel("BK-1002");
    const changedSince = await cancel("BK-1003");
    await Booking.updateOne({ code: "BK-1003" }, { $set: { status: "confirmed" } });
    const email = await act("notification.sendEmail", { customerCode: "CU-101", subject: "Hi", body: "Hello" });
    await request(app).post(`/api/actions/${email.id}/approve`).set(authed(manager));
    const missing = String(new Types.ObjectId());

    const { items, undone, notUndone } = (await undoGroup([changedSince.id, email.id, missing, good.id])).body.data;
    expect([undone, notUndone]).toEqual([1, 3]);
    const reasonOf = (id: string) => items.find((item: { id: string }) => item.id === id).reason;
    expect(reasonOf(good.id)).toBe("");
    expect(reasonOf(changedSince.id)).toContain("changed after this action");
    expect(reasonOf(email.id)).toContain("permanent");
    expect(reasonOf(missing)).toContain("not found");
  });

  it("two clicks at once undo each action exactly once", async () => {
    const ids = [(await cancel("BK-1002")).id, (await cancel("BK-1003")).id];
    const [a, b] = await Promise.all([undoGroup([...ids, ids[0]]), undoGroup(ids)]);
    expect(a.body.data.undone + b.body.data.undone).toBe(2);
    expect(await AuditEvent.countDocuments({ type: "action_undone" })).toBe(2);
  });

  it("never touches another company, and needs a manager and a sensible list", async () => {
    const { id } = await cancel("BK-1002");
    const foreign = await undoGroup([id], await login("manager@globex.test"));
    expect(foreign.body.data).toMatchObject({ undone: 0, notUndone: 1 });
    expect(foreign.body.data.items[0].summary).toBe("Unknown action");
    expect((await booking("BK-1002")).status).toBe("cancelled");

    expect((await undoGroup([id], await login("auditor@acme.test"))).status).toBe(403);
    expect((await undoGroup([])).status).toBe(400);
    expect((await undoGroup(["nope"])).status).toBe(400);
    expect((await undoGroup(Array.from({ length: 51 }, () => String(new Types.ObjectId())))).status).toBe(400);
  });
});

describe("Home", () => {
  it("shows what waits, what was blocked today, what can be undone and who is paused", async () => {
    await cancel("BK-1001"); // waits
    const done = await cancel("BK-1002");
    await act("booking.applyDiscount", { bookingCode: "BK-1005", percent: 40 }); // blocked
    const admin = await login("admin@acme.test");
    const agents = (await request(app).get("/api/agents").set(authed(admin))).body.data as { id: string; name: string }[];
    await request(app).post(`/api/agents/${agents.find((agent) => agent.name === "Support Copilot")!.id}/pause`).set(authed(admin));

    const { data } = (await home()).body;
    expect([data.waiting.count, data.blockedToday.count, data.undoable.count]).toEqual([1, 1, 1]);
    expect(data.undoable.items[0]).toMatchObject({ id: done.id, canUndo: true });
    expect(data.pausedAgents).toEqual(["Support Copilot"]);
    expect(JSON.stringify(data)).not.toContain("beforeSnapshot");
  });

  it("counts today from the person's own midnight, lists at most three, and leaves out old and permanent actions", async () => {
    for (const code of ["BK-1002", "BK-1003", "BK-1004", "BK-1006"]) await cancel(code);
    const email = await act("notification.sendEmail", { customerCode: "CU-101", subject: "Hi", body: "Hello" });
    await request(app).post(`/api/actions/${email.id}/approve`).set(authed(manager));
    await act("booking.applyDiscount", { bookingCode: "BK-1005", percent: 40 });
    await ActionRecord.collection.updateOne({ "params.bookingCode": "BK-1002" }, { $set: { createdAt: new Date(Date.now() - 8 * 86400000) } });

    const { data } = (await home()).body;
    expect(data.undoable.count).toBe(3);
    expect((await home(manager, { since: new Date(Date.now() + 60000).toISOString() })).body.data.blockedToday.count).toBe(0);
    expect((await home(manager, { since: "nonsense" })).status).toBe(400);
  });

  it("is open to every signed-in role and shows only their own company", async () => {
    await cancel("BK-1001");
    expect((await home(await login("auditor@acme.test"))).body.data.waiting.count).toBe(1);
    expect((await home(await login("manager@globex.test"))).body.data.waiting.count).toBe(0);
    expect((await request(app).get("/api/home")).status).toBe(401);
  });
});
