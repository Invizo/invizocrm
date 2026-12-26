import { test } from "node:test";
import assert from "node:assert/strict";
import { bulkSummary, skipReason } from "@/lib/support/bulk";
import type { SupportPermissions } from "@/lib/support/permissions";

const junior = { handleAny: false, assignOthers: false, escalate: true } as unknown as SupportPermissions;
const manager = { handleAny: true, assignOthers: true, escalate: false } as unknown as SupportPermissions;
const row = (over: Partial<{ status: "OPEN" | "PENDING" | "SOLVED"; assigneeId: string | null; tags: string[] }> = {}) => ({
  id: "t",
  websiteId: 1,
  status: "OPEN" as const,
  assigneeId: null,
  tags: [],
  channel: "CHAT",
  ...over,
});

test("bulk: each conversation is checked against the member's own permissions", () => {
  assert.equal(skipReason({ action: "solve" }, junior, "me", row()), null);
  assert.equal(skipReason({ action: "solve" }, junior, "me", row({ assigneeId: "someone" })), "not_yours");
  assert.equal(skipReason({ action: "solve" }, junior, "me", row({ tags: ["escalated"] })), "not_yours");
  assert.equal(skipReason({ action: "solve" }, manager, "boss", row({ status: "SOLVED" })), "already");
  assert.equal(skipReason({ action: "reopen" }, manager, "boss", row()), "already");
  assert.equal(skipReason({ action: "reopen" }, manager, "boss", row({ status: "SOLVED" })), null);
  assert.equal(skipReason({ action: "assign", assigneeId: "me" }, junior, "me", row({ assigneeId: "me" })), "already");
  assert.equal(skipReason({ action: "tag", tag: "billing" }, manager, "boss", row({ tags: ["billing"] })), "already");
  assert.equal(skipReason({ action: "snooze", until: new Date() }, manager, "boss", row({ status: "SOLVED" })), "solved");
});

test("bulk: the result says what changed and why the rest was skipped", () => {
  assert.equal(bulkSummary("solved", { changed: 5, skipped: [] }), "5 solved.");
  assert.equal(
    bulkSummary("solved", { changed: 8, skipped: [{ reason: "already", count: 2 }] }),
    "8 solved. 2 skipped: were already that way.",
  );
  assert.equal(
    bulkSummary("assigned", {
      changed: 1,
      skipped: [
        { reason: "not_yours", count: 2 },
        { reason: "already", count: 1 },
      ],
    }),
    "1 assigned. 3 skipped: 2 belong to another agent, 1 were already that way.",
  );
});

test("bulk: mixed permissions, the 100 limit and ids from another workspace", async () => {
  const { systemDb } = await import("@/lib/db");
  const prisma = systemDb();
  const tickets = await import("@/lib/support/tickets");
  const { bulkUpdate, BulkError } = await import("@/lib/support/bulk");
  const { requireTenant } = await import("@/lib/support/tenant");
  const stamp = Date.now();
  const workspace = await prisma.workspace.create({ data: { name: "Bulk test", slug: `bulk-test-${stamp}` } });
  const other = await prisma.workspace.create({ data: { name: "Bulk other", slug: `bulk-other-${stamp}` } });
  const website = await prisma.website.create({
    data: { workspaceId: workspace.id, name: "Website", slug: `bulk-app-${stamp}` },
  });
  const otherWebsite = await prisma.website.create({
    data: { workspaceId: other.id, name: "Website", slug: `bulk-other-app-${stamp}` },
  });
  const tenant = requireTenant({ workspaceId: workspace.id, websiteId: website.id });
  const base = { workspaceId: workspace.id, websiteIds: [website.id], userId: "me" };
  try {
    const open = await Promise.all([1, 2, 3].map((n) => tickets.createTicket(tenant, { subject: `T${n}`, channel: "CHAT" })));
    const taken = await tickets.createTicket(tenant, { subject: "Taken", channel: "CHAT" });
    await tickets.assignTicket(tenant, taken.id, "someone-else");
    const foreign = await tickets.createTicket(requireTenant({ workspaceId: other.id, websiteId: otherWebsite.id }), {
      subject: "Foreign",
      channel: "CHAT",
    });

    const solved = await bulkUpdate({
      ...base,
      permissions: junior,
      ids: [...open.map((t) => t.id), taken.id, foreign.id],
      action: { action: "solve" },
    });
    assert.equal(solved.changed, 3);
    assert.deepEqual(Object.fromEntries(solved.skipped.map((s) => [s.reason, s.count])), { not_found: 1, not_yours: 1 });
    assert.equal(
      (await tickets.getTicket(requireTenant({ workspaceId: other.id, websiteId: otherWebsite.id }), foreign.id)).ticket.status,
      "OPEN",
    );

    const tagged = await bulkUpdate({
      ...base,
      permissions: manager,
      ids: open.map((t) => t.id),
      action: { action: "tag", tag: " Billing " },
    });
    assert.equal(tagged.changed, 3);
    assert.deepEqual((await tickets.getTicket(tenant, open[0].id)).ticket.tags, ["billing"]);

    await assert.rejects(
      () =>
        bulkUpdate({
          ...base,
          permissions: manager,
          ids: Array.from({ length: 101 }, (_, i) => `id-${i}`),
          action: { action: "solve" },
        }),
      BulkError,
    );
    await assert.rejects(
      () =>
        bulkUpdate({ ...base, permissions: junior, ids: [open[0].id], action: { action: "assign", assigneeId: "someone-else" } }),
      /cannot assign/,
    );
    await assert.rejects(
      () => bulkUpdate({ ...base, permissions: junior, ids: [open[0].id], action: { action: "tag", tag: "escalated" } }),
      /Pass it upward/,
    );
    await assert.rejects(
      () =>
        bulkUpdate({
          ...base,
          permissions: manager,
          ids: [open[0].id],
          action: { action: "snooze", until: new Date(Date.now() - 1000) },
        }),
      /future/,
    );
  } finally {
    await prisma.website.deleteMany({ where: { id: { in: [website.id, otherWebsite.id] } } });
    await prisma.workspace.deleteMany({ where: { id: { in: [workspace.id, other.id] } } });
  }
});
