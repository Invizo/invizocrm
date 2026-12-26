import { test } from "node:test";
import assert from "node:assert/strict";

test("counts come from recorded runs, per flow, period and website", async () => {
  const { systemDb } = await import("@/lib/db");
  const prisma = systemDb();
  const store = await import("./store");
  const { flowCounts, noCounts } = await import("./counts");
  const { createTicket } = await import("@/lib/support/tickets");
  const { requireTenant } = await import("@/lib/support/tenant");

  const stamp = Date.now();
  const workspace = await prisma.workspace.create({ data: { name: "Counts", slug: `counts-${stamp}` } });
  const mk = async (n: string) =>
    requireTenant({
      workspaceId: workspace.id,
      websiteId: (await prisma.website.create({ data: { workspaceId: workspace.id, name: n, slug: `counts-${n}-${stamp}` } })).id,
    });
  const a = await mk("a");
  const b = await mk("b");
  const now = new Date();
  const ago = (days: number) => new Date(now.getTime() - days * 86_400_000);
  try {
    const steps = [
      { id: "s", type: "ask", text: "Your phone number?", detail: "phone" },
      { id: "e", type: "end" },
    ];
    const publish = async (name: string) => {
      const { id } = await store.createFlow(a, name);
      await store.saveFlow(a, id, { draft: { trigger: { type: "new" }, steps } });
      await store.publishFlow(a, id);
      return { id, versionId: (await prisma.supportFlow.findUniqueOrThrow({ where: { id } })).publishedVersionId! };
    };
    const used = await publish("used");
    const fresh = await publish("fresh");
    const run = async (status: string, startedDaysAgo: number, idleDays = 0, state: object = {}) => {
      const ticket = await createTicket(a, {
        subject: "x",
        channel: "CHAT",
        visitorKey: "s",
        visitorId: null,
        requesterEmail: null,
        requesterName: null,
        tags: [],
      });
      await prisma.supportFlowRun.create({
        data: {
          ...a,
          flowId: used.id,
          versionId: used.versionId,
          ticketId: ticket.id,
          status,
          state,
          startedAt: ago(startedDaysAgo),
          updatedAt: ago(idleDays),
        },
      });
    };
    await run("FINISHED", 1, 0, { at: null, lead: true, booked: true });
    await run("FINISHED", 20);
    await run("HANDED", 2, 0, { at: null, lead: true });
    await run("RUNNING", 3, 2, { at: "s" });
    await run("RUNNING", 5, 3, { at: "s" }); // Waiting for three days: left, whatever it says.
    await run("RUNNING", 0, 0, { at: "s" }); // Still in it.
    await run("HANDED", 200);

    assert.deepEqual((await flowCounts(a, 7, now))[used.id], {
      ...{ reached: true, started: 5, finished: 1, handed: 1, left: 2, leads: 2, viewings: 1, stops: { s: 2 } },
    });
    assert.deepEqual((await flowCounts(a, 30, now))[used.id], {
      ...{ reached: true, started: 6, finished: 2, handed: 1, left: 2, leads: 2, viewings: 1, stops: { s: 2 } },
    });
    assert.equal((await flowCounts(a, 30, now))[fresh.id], undefined, "no runs: nothing is claimed, and the page says so");
    assert.equal(noCounts().reached, false);
    assert.deepEqual(await flowCounts(b, 30, now), {});
  } finally {
    await prisma.supportTicket.deleteMany({ where: { workspaceId: workspace.id } });
    await prisma.workspace.deleteMany({ where: { id: workspace.id } });
  }
});
