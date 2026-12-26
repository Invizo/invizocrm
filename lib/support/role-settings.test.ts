import { test } from "node:test";
import assert from "node:assert/strict";
import type { RoleOverrides, SupportLevel } from "@/lib/support/permissions";

type Who = SupportLevel | "admin";

async function world() {
  const { systemDb } = await import("@/lib/db");
  const prisma = systemDb();
  const { supportPermissionsFor } = await import("@/lib/support/role-settings");
  const stamp = `${Date.now()}${Math.round(Math.random() * 1e6)}`;
  const workspace = await prisma.workspace.create({ data: { name: "Roles test", slug: `roles-test-${stamp}` } });
  const other = await prisma.workspace.create({ data: { name: "Roles other", slug: `roles-other-${stamp}` } });
  const user = await prisma.user.create({ data: { name: "Lead", email: `lead-${stamp}@roles.test` } });
  // The editor is rebuilt from the database each time, as a route does on every request.
  const permissions = (who: Who, workspaceId = workspace.id) =>
    supportPermissionsFor(workspaceId, who === "admin" ? null : who, who === "admin");
  const as = async (who: Who, workspaceId = workspace.id) => ({
    userId: user.id,
    workspaceId,
    isAdmin: who === "admin",
    permissions: await permissions(who, workspaceId),
  });
  const stored = async (workspaceId = workspace.id) =>
    Object.fromEntries(
      (await prisma.supportRoleSetting.findMany({ where: { workspaceId } })).map((row) => [row.level, row.overrides]),
    ) as RoleOverrides;
  const cleanup = async () => {
    await prisma.workspace.deleteMany({ where: { id: { in: [workspace.id, other.id] } } });
    await prisma.user.deleteMany({ where: { id: user.id } });
  };
  return { prisma, workspace, other, user, as, stored, permissions, cleanup };
}

test("a saved capability is what that workspace's members get, and no other workspace's", async () => {
  const { editRoleCapabilities } = await import("@/lib/support/role-settings");
  const w = await world();
  try {
    const before = await w.permissions("junior");
    assert.deepEqual([before.editHelp, before.escalate], [false, true]);

    const saved = await editRoleCapabilities(await w.as("manager"), {
      junior: { editHelp: true, escalate: true, handleAny: false },
      agent: { viewWorkload: false, editHelp: true },
    });
    assert.ok(saved.ok);
    assert.deepEqual(
      saved.capabilities.find((row) => row.key === "editHelp")?.junior,
      true,
      "the answer is the table as it now stands",
    );
    assert.deepEqual(
      await w.stored(),
      { junior: { editHelp: true }, agent: { viewWorkload: false } },
      "only what differs from the built-in set is stored",
    );
    assert.equal(
      (await w.prisma.supportRoleSetting.findFirstOrThrow({ where: { workspaceId: w.workspace.id, level: "junior" } }))
        .updatedByUserId,
      w.user.id,
    );

    const junior = await w.permissions("junior");
    assert.deepEqual([junior.editHelp, junior.escalate, junior.handleAny, junior.level], [true, true, false, "junior"]);
    assert.equal((await w.permissions("agent")).viewWorkload, false);
    assert.equal((await w.permissions("admin")).viewWorkload, true);
    assert.deepEqual(await w.permissions("junior", w.other.id), before, "another workspace keeps the built-in levels");
    assert.deepEqual(await w.stored(w.other.id), {});

    // Saving one level leaves the choices of the others alone.
    assert.ok((await editRoleCapabilities(await w.as("manager"), { junior: { editHelp: true, editMacros: true } })).ok);
    assert.deepEqual(await w.stored(), { junior: { editHelp: true, editMacros: true }, agent: { viewWorkload: false } });
  } finally {
    await w.cleanup();
  }
});

test("saving the table: the manager column, what one lacks, unknown names, and the reset", async () => {
  const { editRoleCapabilities } = await import("@/lib/support/role-settings");
  const w = await world();
  const status = async (role: Who, roles: unknown, workspaceId = w.workspace.id) => {
    const result = await editRoleCapabilities(await w.as(role, workspaceId), roles);
    return result.ok ? 200 : result.status;
  };
  try {
    assert.equal(
      await status("manager", { manager: { editSettings: false } }),
      403,
      "a manager cannot change the manager column",
    );
    assert.equal(await status("agent", { junior: { editHelp: true } }), 403);
    assert.equal(await status("junior", { junior: { handleAny: true } }), 403);
    for (const roles of [
      { owner: { manageTeam: true } },
      { junior: { isAdmin: true } },
      { junior: { editHelp: "yes" } },
      {},
      null,
    ])
      assert.equal(await status("admin", roles), 400, JSON.stringify(roles));
    assert.deepEqual(await w.stored(), {}, "a refused save stores nothing");

    // An admin narrows the Manager level; from the next request the manager can no longer hand that capability out.
    assert.equal(await status("admin", { manager: { editWidget: false }, agent: { editWidget: true } }), 200);
    assert.equal((await w.permissions("manager")).editWidget, false);
    assert.equal(await status("manager", { junior: { editWidget: true } }), 403);
    assert.equal(
      await status("manager", { agent: { editWidget: true, editSettings: true } }),
      200,
      "leaving on what is on is fine, and they give what they hold",
    );
    assert.deepEqual(await w.stored(), { manager: { editWidget: false }, agent: { editWidget: true, editSettings: true } });

    // Reset: a level sent empty loses its row; the others keep theirs.
    assert.equal(await status("manager", { agent: {} }), 200);
    assert.deepEqual(await w.stored(), { manager: { editWidget: false } });
    assert.deepEqual(await w.permissions("agent"), await w.permissions("agent", w.other.id));
    assert.equal(await status("admin", { manager: {}, agent: {}, junior: {} }), 200);
    assert.equal(
      await w.prisma.supportRoleSetting.count({ where: { workspaceId: w.workspace.id } }),
      0,
      "back to the built-in levels leaves no rows",
    );

    // With the team capability switched off, a manager edits nothing, and an admin still does.
    assert.equal(await status("admin", { manager: { manageTeam: false } }), 200);
    assert.equal(await status("manager", { junior: { editHelp: true } }), 403);
    assert.equal(await status("admin", { manager: {} }), 200);

    // Deleting the workspace takes its table with it.
    assert.equal(await status("admin", { junior: { editHelp: true } }), 200);
    await w.prisma.workspace.delete({ where: { id: w.workspace.id } });
    assert.equal(await w.prisma.supportRoleSetting.count({ where: { workspaceId: w.workspace.id } }), 0);
  } finally {
    await w.cleanup();
  }
});
