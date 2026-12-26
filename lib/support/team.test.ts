import assert from "node:assert/strict";
import { test } from "node:test";
import { systemDb } from "@/lib/db";
import { autoAssign, loadWorkload, setCapacity } from "@/lib/support/assignment";
import { supportPermissions, type SupportLevel } from "@/lib/support/permissions";
import { changeSupportLevel, removeSupportMember, type TeamManager } from "@/lib/support/team";
import { createTicket } from "@/lib/support/tickets";
import { loadWebsiteOverview, setResponsible } from "@/lib/support/websites";
import { setActive } from "@/lib/workspace/people";
import { contextOf, makePerson, makeWorkspace, removeWorkspaces } from "@/tests/support/people";
import { supportWorld } from "@/tests/support/support";

const acting = (workspaceId: string, userId: string, level: SupportLevel | null, isAdmin = false): TeamManager => ({
  workspaceId,
  userId,
  displayName: "Manager",
  permissions: supportPermissions(level, isAdmin),
});

test("changing a level: conversations stay, and admins, oneself and other workspaces are refused", async () => {
  const w = await supportWorld();
  const elsewhere = await makeWorkspace("Team other");
  try {
    const lead = await w.member("lead", "manager");
    const jo = await w.member("jo", "junior");
    const nia = await w.member("nia", null);
    const admin = await w.member("admin", "admin");
    const idle = await w.member("idle", "admin");
    const outsider = await makePerson(elsewhere, "REGULAR", { name: "outsider", supportLevel: "junior" });
    const manager = acting(w.workspaceId, lead, "manager");
    const held = [await w.ticket(jo), await w.ticket(jo)];

    assert.deepEqual(await changeSupportLevel(manager, jo, "agent"), { ok: true });
    assert.equal(
      await systemDb().supportTicket.count({ where: { id: { in: held }, assigneeId: jo } }),
      2,
      "open conversations stay assigned",
    );
    const row = (await loadWorkload(w.workspaceId)).find((entry) => entry.userId === jo);
    assert.deepEqual(
      [row?.level, row?.isAdmin, row?.capacity, row?.unsolved, row?.email],
      ["agent", false, 5, 2, await w.emailOf(jo)],
      "the list shows the new level and its default capacity",
    );

    // An admin who holds a chat is listed, one who never worked in the inbox is not.
    await w.ticket(admin);
    const team = new Map((await loadWorkload(w.workspaceId)).map((entry) => [entry.userId, entry]));
    assert.deepEqual(
      [team.get(admin)?.isAdmin, team.get(admin)?.unsolved, team.has(idle), team.has(nia), team.has(outsider)],
      [true, 1, false, false, false],
    );

    const status = async (by: TeamManager, userId: string, level: unknown) => {
      const result = await changeSupportLevel(by, userId, level);
      return result.ok ? 200 : result.status;
    };
    assert.equal(await status(manager, nia, "junior"), 200, "someone without support access is given a level");
    assert.equal(await status(manager, jo, "admin"), 400, "nobody is made an admin here");
    assert.equal(await status(manager, admin, "junior"), 403, "an admin has everything and no level to change");
    assert.equal(
      await status(acting(w.workspaceId, idle, null, true), admin, "junior"),
      403,
      "not even by another admin from this page",
    );
    assert.equal(await status(manager, lead, "junior"), 400, "not one's own level");
    assert.equal(await status(manager, outsider, "agent"), 404, "another workspace's member is not found");
    assert.equal(await status(acting(w.workspaceId, jo, "agent"), lead, "junior"), 403, "an agent cannot manage the team");
    assert.equal(await status(acting(w.workspaceId, idle, null, true), lead, "junior"), 200, "an admin may lower a manager");
    const kept = await systemDb().membership.findMany({
      where: { userId: { in: [admin, outsider] } },
      select: { kind: true, supportLevel: true },
    });
    assert.deepEqual(
      kept.map((member) => `${member.kind} ${member.supportLevel}`).sort(),
      ["ADMIN null", "REGULAR junior"],
      "refused changes changed nothing",
    );
  } finally {
    await w.cleanup();
    await removeWorkspaces(elsewhere);
  }
});

test("removing: unsolved work returns to the queue, history stays, and the person keeps the rest of the CRM", async () => {
  const w = await supportWorld();
  try {
    const lead = await w.member("lead", "manager");
    const second = await w.member("second", "manager");
    const jo = await w.member("jo", "agent");
    const admin = await w.member("admin", "admin");
    const manager = acting(w.workspaceId, lead, "manager");
    const open = [await w.ticket(jo), await w.ticket(jo), await w.ticket(jo, { status: "PENDING" })];
    const solved = await w.ticket(jo, { status: "SOLVED" });
    const kept = await w.ticket(lead);
    await setCapacity(w.workspaceId, jo, 3);
    await w.online(jo);
    assert.equal(await setResponsible(w.workspaceId, w.tenant.websiteId, [jo, lead]), true);

    const refusedAdmin = await removeSupportMember(manager, admin);
    assert.equal(!refusedAdmin.ok && refusedAdmin.status, 403);
    const self = await removeSupportMember(manager, lead);
    assert.equal(!self.ok && self.status, 400);

    assert.deepEqual(await removeSupportMember(manager, jo), { ok: true, released: 3 });
    assert.equal(
      await systemDb().supportTicket.count({ where: { id: { in: open }, assigneeId: null } }),
      3,
      "unsolved conversations are unassigned",
    );
    assert.equal(await w.assigneeOf(solved), jo, "a solved conversation keeps its history");
    assert.equal(await w.assigneeOf(kept), lead, "other members keep their work");
    const member = await systemDb().membership.findFirstOrThrow({ where: { workspaceId: w.workspaceId, userId: jo } });
    assert.deepEqual([member.supportLevel, member.deactivatedAt], [null, null], "only the support access ended");
    assert.equal(await systemDb().supportAgentProfile.count({ where: { userId: jo } }), 0);
    assert.equal(await systemDb().supportPresence.count({ where: { userId: jo } }), 0);
    assert.deepEqual(
      (await loadWebsiteOverview(w.workspaceId)).websites[0].responsible.map((entry) => entry.id),
      [lead],
      "the website no longer lists them",
    );
    const again = await removeSupportMember(manager, jo);
    assert.equal(!again.ok && again.status, 404);
    assert.deepEqual(await removeSupportMember(manager, second), { ok: true, released: 0 }, "a manager removes another manager");
  } finally {
    await w.cleanup();
  }
});

test("deactivating a person returns their open conversations and ends their responsibility", async () => {
  const w = await supportWorld();
  try {
    const admin = await w.member("admin", "admin");
    const jo = await w.member("jo", "agent");
    await w.responsible([jo]);
    await w.online(jo);
    const open = [await w.ticket(jo), await w.ticket(jo), await w.ticket(jo)];
    const solved = await w.ticket(jo, { status: "SOLVED" });
    await setActive(await contextOf(admin, w.workspaceId), jo, false);
    assert.equal(await systemDb().supportTicket.count({ where: { id: { in: open }, assigneeId: null } }), 3);
    assert.equal(await w.assigneeOf(solved), jo);
    assert.equal(await systemDb().supportWebsiteMember.count({ where: { userId: jo } }), 0);
    const next = await w.ticket();
    await autoAssign(w.tenant, next);
    assert.notEqual(await w.assigneeOf(next), jo, "and receives nothing new");
  } finally {
    await w.cleanup();
  }
});

test("a hand-off racing a removal never lands on the removed member", async () => {
  const w = await supportWorld();
  try {
    const manager = acting(w.workspaceId, await w.member("lead", "manager"), "manager");
    for (let round = 0; round < 6; round += 1) {
      const agent = await w.member(`agent${round}`, "agent");
      await w.online(agent);
      const chats = await Promise.all(
        [0, 1, 2].map(() => createTicket(w.tenant, { subject: "Chat", channel: "CHAT", requesterName: "Visitor" })),
      );
      // Whichever order the lock grants, the removal's sweep or the membership check keeps the chat off the removed agent.
      await Promise.all([
        autoAssign(w.tenant, chats[0].id),
        removeSupportMember(manager, agent),
        autoAssign(w.tenant, chats[1].id),
        autoAssign(w.tenant, chats[2].id),
      ]);
      assert.equal(
        await systemDb().supportTicket.count({ where: { workspaceId: w.workspaceId, assigneeId: agent } }),
        0,
        `round ${round}`,
      );
    }
  } finally {
    await w.cleanup();
  }
});
