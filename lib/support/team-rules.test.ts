import assert from "node:assert/strict";
import test from "node:test";
import { SUPPORT_LEVELS, supportPermissions, type RoleOverrides, type SupportLevel } from "@/lib/support/permissions";
import {
  canGrant,
  decideRoleEdit,
  decideTeamAction,
  editableLevels,
  type TeamAction,
  type TeamTarget,
} from "@/lib/support/team-rules";

const ADMIN = "admin" as const;
type Who = SupportLevel | typeof ADMIN | null;
const permissionsOf = (who: Who, custom?: RoleOverrides) => supportPermissions(who === ADMIN ? null : who, who === ADMIN, custom);
const actor = (who: Who) => ({ userId: "me", permissions: permissionsOf(who) });
const ok = (who: Who, action: TeamAction) => decideTeamAction(actor(who), action).ok;
const other = (level: SupportLevel | null, isAdmin = false): TeamTarget => ({ userId: "other", level, isAdmin });

test("an admin and a manager run the team; nobody else does", () => {
  for (const who of [ADMIN, "manager"] as const)
    assert.equal(ok(who, { kind: "level", target: other(null), nextLevel: "junior" }), true, who);
  for (const who of ["agent", "junior", null] as const) {
    const decision = decideTeamAction(actor(who), { kind: "level", target: other(null), nextLevel: "junior" });
    assert.deepEqual([decision.ok, decision.ok ? 0 : decision.status], [false, 403], String(who));
    assert.equal(ok(who, { kind: "remove", target: other("junior") }), false, `${who} remove`);
    assert.equal(ok(who, { kind: "level", target: other("junior"), nextLevel: "agent" }), false, `${who} level`);
  }
});

test("only the three levels are given out, whoever asks", () => {
  for (const who of [ADMIN, "manager"] as const) {
    for (const next of SUPPORT_LEVELS)
      assert.equal(ok(who, { kind: "level", target: other("junior"), nextLevel: next }), true, `${who} sets ${next}`);
    for (const junk of ["", "admin", "ADMIN", null, undefined, 7])
      assert.equal(ok(who, { kind: "level", target: other("junior"), nextLevel: junk }), false, `junk level ${String(junk)}`);
  }
});

test("admins are neither changed nor removed from the team page", () => {
  for (const who of [ADMIN, "manager"] as const) {
    assert.equal(ok(who, { kind: "remove", target: other("manager", true) }), false);
    assert.equal(ok(who, { kind: "level", target: other("manager", true), nextLevel: "junior" }), false);
  }
  assert.deepEqual(decideTeamAction(actor("manager"), { kind: "remove", target: other(null, true) }), {
    ok: false,
    status: 403,
    message: "Admins of the workspace always have full access to support.",
  });
});

test("nobody changes their own level or removes themself, and one manager may remove another", () => {
  const self: TeamTarget = { userId: "me", level: "manager", isAdmin: false };
  assert.equal(ok("manager", { kind: "remove", target: self }), false);
  assert.equal(ok("manager", { kind: "level", target: self, nextLevel: "junior" }), false);
  assert.equal(ok("manager", { kind: "remove", target: other("manager") }), true);
});

const editor = (who: Who, custom: RoleOverrides = {}) => ({ isAdmin: who === ADMIN, permissions: permissionsOf(who, custom) });
const edit = (who: Who, next: unknown, current: RoleOverrides = {}) => decideRoleEdit(editor(who, current), current, next);
const status = (decision: ReturnType<typeof decideRoleEdit>) => (decision.ok ? 200 : decision.status);

test("who edits which column", () => {
  assert.deepEqual(editableLevels(editor(ADMIN)), ["junior", "agent", "manager"]);
  assert.deepEqual(editableLevels(editor("manager")), ["junior", "agent"], "a manager cannot widen their own level");
  for (const role of ["agent", "junior", null] as const) {
    assert.deepEqual(editableLevels(editor(role)), [], String(role));
    assert.equal(status(edit(role, { junior: { editHelp: true } })), 403, `${role} saves nothing`);
  }
  // A manager whose team capability was switched off by an admin no longer edits levels.
  const off = { manager: { manageTeam: false } };
  assert.deepEqual(editableLevels(editor("manager", off)), []);
  assert.equal(status(edit("manager", { junior: { editHelp: true } }, off)), 403);
});

test("a save names the levels it changes, and only changed values are stored", () => {
  const saved = edit("manager", { junior: { editHelp: true, escalate: true, handleAny: false }, agent: { viewWorkload: false } });
  assert.deepEqual(saved, {
    ok: true,
    levels: ["junior", "agent"],
    overrides: { junior: { editHelp: true }, agent: { viewWorkload: false } },
  });
  assert.deepEqual(edit(ADMIN, { manager: { editSettings: false } }), {
    ok: true,
    levels: ["manager"],
    overrides: { manager: { editSettings: false } },
  });
  // An empty level is a reset: the level is named, and nothing is left to store for it.
  assert.deepEqual(edit("manager", { junior: {} }, { junior: { editHelp: true } }), {
    ok: true,
    levels: ["junior"],
    overrides: {},
  });
});

test("the Manager column, unknown levels and unknown capabilities are refused", () => {
  const refused = edit("manager", { manager: { manageTeam: true } });
  assert.deepEqual(refused, { ok: false, status: 403, message: "Only an admin can change the Manager level." });
  assert.equal(
    status(edit("manager", { junior: { editHelp: true }, manager: {} })),
    403,
    "one refused level refuses the whole save",
  );
  for (const next of [
    { owner: { manageTeam: true } },
    { junior: { isAdmin: true } },
    { junior: { replyOwn: false } },
    { junior: { level: "manager" } },
    { junior: { editHelp: "yes" } },
    { junior: null },
    { junior: [] },
    {},
    null,
    "x",
    [],
  ]) {
    assert.equal(status(edit(ADMIN, next)), 400, JSON.stringify(next));
  }
});

test("nobody gives a capability their own level lacks, except an admin", () => {
  // An admin narrowed the Manager level: no widget changes.
  const current: RoleOverrides = { manager: { editWidget: false } };
  const grant = edit("manager", { agent: { editWidget: true } }, current);
  assert.deepEqual([grant.ok, status(grant), !grant.ok && /Change the chat window/.test(grant.message)], [false, 403, true]);
  assert.equal(canGrant(editor("manager", current), "editWidget"), false);
  assert.equal(status(edit(ADMIN, { agent: { editWidget: true } }, current)), 200);
  assert.equal(status(edit("manager", { agent: { editSettings: true } }, current)), 200, "what the manager holds can be given");
  // Managers do not escalate themselves, yet may let a level escalate.
  assert.equal(status(edit("manager", { agent: { escalate: true } })), 200);
  // Already on: leaving it ticked is not a grant. Switching anything off is always allowed.
  const given: RoleOverrides = { manager: { editWidget: false }, agent: { editWidget: true } };
  assert.equal(status(edit("manager", { agent: { editWidget: true, viewWorkload: false } }, given)), 200);
  // Leaving a capability out puts it back to built-in, which counts as a grant when that switches it on.
  const narrowed: RoleOverrides = { manager: { editHelp: false }, agent: { editHelp: false } };
  assert.equal(status(edit("manager", { agent: {} }, narrowed)), 403, "a reset cannot hand back what the manager lost");
  assert.equal(status(edit("manager", { agent: { editHelp: false } }, narrowed)), 200);
});
