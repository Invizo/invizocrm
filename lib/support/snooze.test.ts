import { test } from "node:test";
import assert from "node:assert/strict";
import { INBOX_VIEWS, awakeWhere, snoozeTimeError, viewWhere } from "@/lib/support/views";

const now = new Date("2026-12-18T10:00:00Z");

test("snooze time must be ahead of now and within 90 days", () => {
  assert.equal(snoozeTimeError(new Date("2026-12-19T09:00:00Z"), now), null);
  assert.match(snoozeTimeError(new Date("2026-12-18T09:59:00Z"), now) ?? "", /future/);
  assert.match(snoozeTimeError(now, now) ?? "", /future/);
  assert.match(snoozeTimeError(new Date("2027-03-19T10:00:01Z"), now) ?? "", /90 days/);
  assert.equal(snoozeTimeError(new Date("2027-03-18T10:00:00Z"), now), null);
  assert.match(snoozeTimeError(new Date("nonsense"), now) ?? "", /date and time/);
});

test("working views leave out snoozed conversations; Snoozed lists only them", () => {
  for (const view of ["inbox", "mine", "unassigned", "unread"] as const) {
    assert.deepEqual(viewWhere(view, "u1", [], now).AND, [awakeWhere(now)], view);
  }
  // Waiting, solved, and starred still show a snoozed conversation: it is parked, not hidden from search or records.
  for (const view of ["pending", "solved", "starred"] as const) assert.equal(viewWhere(view, "u1", [], now).AND, undefined, view);
  assert.deepEqual(viewWhere("snoozed", "u1", [], now), { isSpam: false, snoozedUntil: { gt: now }, status: { not: "SOLVED" } });
  assert.ok(INBOX_VIEWS.some((view) => view.id === "snoozed" && view.label === "Snoozed"));
});

test("snooze: leaves the inbox, comes back on time, on a visitor message and when solved", async () => {
  const { systemDb } = await import("@/lib/db");
  const prisma = systemDb();
  const tickets = await import("@/lib/support/tickets");
  const { wakeSnoozedJob } = await import("@/lib/support-bot/worker");
  const { requireTenant, scopeOf } = await import("@/lib/support/tenant");
  const stamp = Date.now();
  const workspace = await prisma.workspace.create({ data: { name: "Snooze test", slug: `snooze-test-${stamp}` } });
  const website = await prisma.website.create({
    data: { workspaceId: workspace.id, name: "Website", slug: `snooze-app-${stamp}` },
  });
  const tenant = requireTenant({ workspaceId: workspace.id, websiteId: website.id });
  const scope = scopeOf(tenant);
  const inbox = async () => (await tickets.listTickets(scope, { view: "inbox", userId: "agent-1" })).tickets.map((t) => t.id);
  const snoozed = async () => (await tickets.listTickets(scope, { view: "snoozed", userId: "agent-1" })).tickets.map((t) => t.id);
  try {
    const a = await tickets.createTicket(tenant, {
      subject: "A",
      channel: "CHAT",
      firstMessage: { authorType: "VISITOR", body: "Hi" },
    });
    const b = await tickets.createTicket(tenant, {
      subject: "B",
      channel: "CHAT",
      firstMessage: { authorType: "VISITOR", body: "Hi" },
    });
    const c = await tickets.createTicket(tenant, {
      subject: "C",
      channel: "CHAT",
      firstMessage: { authorType: "VISITOR", body: "Hi" },
    });
    const later = new Date(Date.now() + 3_600_000);
    for (const t of [a, b, c]) await tickets.snoozeTicket(tenant, t.id, later, "agent-1");
    assert.deepEqual(await inbox(), []);
    assert.equal((await snoozed()).length, 3);
    assert.equal((await tickets.countViews(scope, "agent-1")).snoozed, 3);

    await assert.rejects(() => tickets.snoozeTicket(tenant, a.id, new Date(Date.now() - 1000), "agent-1"), tickets.SnoozeError);

    // The visitor writes: back at once.
    await tickets.appendMessage(tenant, a.id, { authorType: "VISITOR", body: "Any news?" });
    assert.deepEqual(await inbox(), [a.id]);
    // A note from the team does not end the snooze.
    await tickets.appendMessage(tenant, b.id, { authorType: "NOTE", body: "waiting on the fix" });
    assert.ok(!(await inbox()).includes(b.id));

    // Time passes: the job clears it, moves it up and tells whoever snoozed it, once.
    const past = new Date(later.getTime() + 60_000);
    assert.deepEqual(await wakeSnoozedJob(past), { woken: 2 });
    assert.deepEqual(await wakeSnoozedJob(past), { woken: 0 });
    assert.deepEqual(await snoozed(), []);
    assert.equal(
      await prisma.supportNotificationState.count({ where: { workspaceId: workspace.id, kind: "UNSNOOZED", userId: "agent-1" } }),
      2,
    );

    // Solving ends a snooze, and a solved conversation cannot be snoozed.
    await tickets.snoozeTicket(tenant, c.id, later, "agent-1");
    await tickets.changeStatus(tenant, c.id, "SOLVED");
    assert.equal((await tickets.getTicket(tenant, c.id)).ticket.snoozedUntil, null);
    await assert.rejects(() => tickets.snoozeTicket(tenant, c.id, later, "agent-1"), tickets.SnoozeError);

    // Unsnooze by hand.
    await tickets.snoozeTicket(tenant, b.id, later, "agent-1");
    await tickets.snoozeTicket(tenant, b.id, null, "agent-1");
    assert.ok((await inbox()).includes(b.id));
  } finally {
    await prisma.supportNotificationState.deleteMany({ where: { workspaceId: workspace.id } });
    await prisma.website.deleteMany({ where: { id: website.id } });
    await prisma.workspace.deleteMany({ where: { id: workspace.id } });
  }
});
