import { after, test } from "node:test";
import assert from "node:assert/strict";
import { closeDb, systemDb } from "@/lib/db";
import { autoAssign } from "@/lib/support/assignment";
import { sendChatMessage } from "@/lib/support/chat";
import { loadInboxPage } from "@/lib/support/inbox-data";
import { loadNotificationFeed } from "@/lib/support/notifications";
import { supportPermissions } from "@/lib/support/permissions";
import { scopeOf } from "@/lib/support/tenant";
import { getWebsites } from "@/lib/support/websites";
import { supportWorld } from "@/tests/support/support";

after(closeDb);

const kindsFor = async (userId: string, workspaceId: string, ticketId: string) =>
  (await loadNotificationFeed(userId, workspaceId)).entries
    .filter((entry) => entry.ticketId === ticketId)
    .map((entry) => entry.kind);

test("a question about a property goes to its agent, and otherwise to the website's people while the agent is told", async () => {
  const world = await supportWorld("Property routing");
  try {
    const sam = await world.member("Sam", "agent");
    const ada = await world.member("Ada", "agent");
    await world.responsible([ada]);
    const property = await systemDb().property.create({
      data: { workspaceId: world.workspaceId, name: "14 Harbour Street", currency: "GBP", assignedToId: sam },
    });
    const about = async () => {
      const id = await world.ticket();
      await systemDb().supportTicket.update({ where: { id }, data: { propertyId: property.id } });
      return id;
    };

    await world.online(ada);
    await world.online(sam);
    assert.equal(
      await autoAssign(world.tenant, await about()),
      sam,
      "the property's agent, although Ada is responsible for the website",
    );
    assert.equal(await autoAssign(world.tenant, await world.ticket()), ada, "no property: the website's people");

    await world.online(sam, "AWAY");
    const missed = await about();
    assert.equal(await autoAssign(world.tenant, missed), ada);
    assert.deepEqual(await kindsFor(sam, world.workspaceId, missed), ["PROPERTY"], "the agent of the property hears about it");

    await systemDb().membership.updateMany({ where: { userId: sam }, data: { supportLevel: null } });
    const outside = await about();
    assert.equal(await autoAssign(world.tenant, outside), ada);
    assert.equal(
      await systemDb().supportNotificationState.count({ where: { userId: sam, ticketId: outside } }),
      0,
      "someone without support access is not told",
    );
  } finally {
    await world.cleanup();
  }
});

test("without a chatbot, a new conversation goes to a person at once, inside opening hours only", async () => {
  const world = await supportWorld("No chatbot");
  const hours = (day: [number, number] | null) =>
    systemDb().supportWorkspaceSettings.upsert({
      where: { workspaceId: world.workspaceId },
      create: { workspaceId: world.workspaceId, businessHours: week(day) },
      update: { businessHours: week(day) },
    });
  const week = (day: [number, number] | null) => ({
    timezone: "UTC",
    days: Object.fromEntries(["mon", "tue", "wed", "thu", "fri", "sat", "sun"].map((name) => [name, day])),
  });
  try {
    const sam = await world.member("Sam", "agent");
    const property = await systemDb().property.create({
      data: { workspaceId: world.workspaceId, name: "14 Harbour Street", currency: "GBP", assignedToId: sam },
    });
    const ask = async (visitor: string) =>
      (
        await sendChatMessage(
          world.tenant,
          visitor,
          { message: "Is it still available?" },
          { requester: { propertyId: property.id } },
        )
      ).ticketId;
    await world.online(sam);

    await hours([0, 1440]);
    const open = await ask("visitor-one");
    assert.equal(await world.assigneeOf(open), sam);
    assert.deepEqual(await kindsFor(sam, world.workspaceId, open), ["ASSIGNED"]);

    await hours(null);
    assert.equal(await world.assigneeOf(await ask("visitor-two")), null, "outside the hours it waits for the team");
  } finally {
    await world.cleanup();
  }
});

test("with everyone at capacity the conversation waits unassigned and the managers hear", async () => {
  const world = await supportWorld("All full");
  try {
    const boss = await world.member("Boss", "manager");
    const ada = await world.member("Ada", "agent");
    await systemDb().supportAgentProfile.create({ data: { workspaceId: world.workspaceId, userId: ada, maxOpenChats: 1 } });
    await world.online(ada);
    assert.equal(await autoAssign(world.tenant, await world.ticket()), ada);
    const waiting = await world.ticket();
    assert.equal(await autoAssign(world.tenant, waiting), null);
    assert.equal(await world.assigneeOf(waiting), null);
    assert.deepEqual(await kindsFor(boss, world.workspaceId, waiting), ["UNASSIGNED"]);
    assert.equal(await systemDb().supportNotificationState.count({ where: { userId: ada, ticketId: waiting } }), 0);
  } finally {
    await world.cleanup();
  }
});

test("a junior neither lists nor opens a conversation assigned to somebody else", async () => {
  const world = await supportWorld("Junior view");
  try {
    const ada = await world.member("Ada", "agent");
    const jun = await world.member("Jun", "junior");
    const [theirs, own, free] = [await world.ticket(ada), await world.ticket(jun), await world.ticket()];
    const websites = await getWebsites(world.workspaceId);
    const open = (ticket: string) =>
      loadInboxPage(
        scopeOf(world.tenant),
        websites,
        jun,
        { view: "inbox", q: "", breaching: false, ticket },
        supportPermissions("junior"),
      );

    const refused = await open(theirs);
    assert.equal(refused.detail, null);
    assert.equal(refused.refused, true, "the page says why it is empty");
    assert.ok(!refused.rows.some((row) => row.id === theirs));
    assert.equal((await open(own)).detail?.id, own);
    assert.equal((await open(free)).detail?.id, free, "an unassigned one can be picked up");
  } finally {
    await world.cleanup();
  }
});
