import assert from "node:assert/strict";
import { test } from "node:test";
import {
  hasNoAccess,
  LEVEL_ACTIONS,
  LEVELS,
  may,
  mayCreate,
  mayField,
  maySettings,
  mergeRoles,
  permission,
  reaches,
  readableWhere,
  RECORD_TYPES,
  SETTINGS_AREAS,
  STARTING_ROLES,
  type Access,
  type Level,
  type RecordFacts,
  type RoleRules,
} from "@/lib/access/permissions";
import { roleRules } from "@/lib/access/role-rules";

const role = (part: Partial<RoleRules>): RoleRules => ({ records: {}, permissions: {}, fields: {}, ...part });
const rights = (value: Level) => ({ create: false, read: value, edit: value, delete: value, stream: value });
const person = (roles: RoleRules[], extra: Partial<Access> = {}): Access => ({
  userId: "me",
  admin: false,
  rights: mergeRoles(roles),
  teamIds: ["sales"],
  teamUserIds: ["me", "mate"],
  removeCreated: false,
  ...extra,
});
const record = (extra: Partial<RecordFacts> = {}): RecordFacts => ({
  assignedIds: ["other"],
  teamIds: [],
  collaboratorIds: [],
  ...extra,
});

const RECORDS = {
  mine: record({ assignedIds: ["me"] }),
  teams: record({ teamIds: ["sales", "rent"] }),
  "other team's": record({ teamIds: ["rent"] }),
  foreign: record(),
  unassigned: record({ assignedIds: [null] }),
  "shared with me": record({ collaboratorIds: ["me"] }),
};

test("every level, action and relation gives what EspoCRM's levels mean, and lists agree with single records", () => {
  const expected: Record<Level, (keyof typeof RECORDS)[]> = {
    no: [],
    own: ["mine"],
    team: ["mine", "teams"],
    all: Object.keys(RECORDS) as (keyof typeof RECORDS)[],
  };
  let checked = 0;
  for (const type of RECORD_TYPES)
    for (const value of LEVELS)
      for (const admin of [false, true]) {
        const access = person([role({ records: { [type]: rights(value) } })], { admin });
        for (const action of LEVEL_ACTIONS)
          for (const [name, facts] of Object.entries(RECORDS) as [keyof typeof RECORDS, RecordFacts][]) {
            const reads = action === "read" || action === "stream";
            const wanted = admin || expected[value].includes(name) || (name === "shared with me" && reads && value !== "no");
            assert.equal(may(access, type, action, facts), wanted, `${type} ${action} ${value} ${name} admin=${admin}`);
            if (action !== "delete")
              assert.equal(
                matches(readableWhere(access, type, action), facts),
                wanted,
                `list ${type} ${action} ${value} ${name}`,
              );
            checked += 1;
          }
        for (const other of RECORD_TYPES)
          if (other !== type) assert.equal(may(access, other, "read", RECORDS.mine), admin, `${other} was not set`);
      }
  assert.equal(checked, RECORD_TYPES.length * LEVELS.length * 2 * LEVEL_ACTIONS.length * Object.keys(RECORDS).length);
});

/** What PostgreSQL would answer for the filter. */
function matches(where: ReturnType<typeof readableWhere>, facts: RecordFacts): boolean {
  if ("id" in where) return false;
  if (!("OR" in where)) return true;
  return where.OR!.some((part) => {
    if ("assignedToId" in part) return facts.assignedIds[0] === part.assignedToId;
    if ("agentIds" in part) return facts.assignedIds.includes(part.agentIds!.has);
    if ("collaboratorIds" in part) return facts.collaboratorIds.includes(part.collaboratorIds!.has);
    return "teamIds" in part && facts.teamIds.some((id) => part.teamIds.hasSome.includes(id));
  });
}

test("several roles give the widest right, and off or not set never takes one away", () => {
  const merged = mergeRoles([
    role({
      records: { contact: { create: false, read: "own", edit: "own", delete: "no", stream: "own" }, lead: "off" },
      permissions: { assign: "team" },
    }),
    role({
      records: { contact: { create: true, read: "team", edit: "no", delete: "no", stream: "no" }, lead: rights("own") },
      permissions: { export: true, assign: "no" },
    }),
    role({ records: { contact: "off" } }),
  ]);
  assert.deepEqual(merged.records.contact, { create: true, read: "team", edit: "own", delete: "no", stream: "own" });
  assert.equal(merged.records.lead.read, "own");
  assert.equal(merged.permissions.assign, "team");
  assert.equal(merged.permissions.export, true);
  assert.equal(merged.permissions.erase, false);
});

test("editing, deleting and the timeline never reach further than reading", () => {
  const saved = roleRules.parse(
    role({ records: { deal: { create: true, read: "own", edit: "all", delete: "team", stream: "all" } } }),
  );
  assert.deepEqual(saved.records.deal, { create: true, read: "own", edit: "own", delete: "own", stream: "own" });
  assert.throws(() => roleRules.parse(role({ permissions: { everything: true } as never })));
  assert.throws(() => roleRules.parse(role({ records: { passwords: rights("all") } as never })));
});

test("a refused field stays refused until a role explicitly allows it", () => {
  const hidden = role({
    records: { property: rights("all") },
    fields: { property: { lowestPrice: { read: false, edit: false } } },
  });
  const silent = role({ records: { property: rights("all") } });
  const open = role({ fields: { property: { lowestPrice: { read: true } } } });
  assert.equal(mayField(person([hidden]), "property", "lowestPrice", "read"), false);
  assert.equal(mayField(person([hidden, silent]), "property", "lowestPrice", "read"), false);
  assert.equal(mayField(person([hidden, open]), "property", "lowestPrice", "read"), true);
  assert.equal(mayField(person([hidden, open]), "property", "lowestPrice", "edit"), false);
  assert.equal(mayField(person([hidden]), "property", "price", "edit"), true);
  assert.equal(mayField(person([hidden], { admin: true }), "property", "lowestPrice", "read"), true);
  // Nobody edits what they cannot read.
  const odd = role({ fields: { property: { notes: { read: false, edit: true } } } });
  assert.equal(mayField(person([odd]), "property", "notes", "edit"), false);
});

test("people may delete what they just created, when the workspace allows it", () => {
  const now = new Date("2027-03-03T12:00:00Z");
  const roles = [role({ records: { lead: { create: true, read: "own", edit: "own", delete: "no", stream: "own" } } })];
  const minutesAgo = (minutes: number, extra: Partial<RecordFacts> = {}) =>
    record({ assignedIds: ["me"], createdById: "me", createdAt: new Date(now.getTime() - minutes * 60_000), ...extra });
  const access = person(roles, { removeCreated: true });
  assert.equal(may(access, "lead", "delete", minutesAgo(10), now), true);
  assert.equal(may(access, "lead", "delete", minutesAgo(48 * 60), now), false);
  assert.equal(may(access, "lead", "delete", minutesAgo(10, { assignedIds: ["other"] }), now), false);
  assert.equal(may(access, "lead", "delete", minutesAgo(10, { createdById: "other" }), now), false);
  assert.equal(may(person(roles), "lead", "delete", minutesAgo(10), now), false);
});

test("nothing without a role, and settings only for admins", () => {
  const nobody = person([]);
  assert.equal(hasNoAccess(nobody), true);
  for (const type of RECORD_TYPES) assert.equal(mayCreate(nobody, type), false);
  for (const area of SETTINGS_AREAS) {
    assert.equal(maySettings(nobody, area), false);
    assert.equal(maySettings(person([], { admin: true }), area), true);
    assert.equal(maySettings(person([role({ permissions: { audit: true } })]), area), area === "history");
  }
});

test("special permissions cover oneself, the team or everyone", () => {
  const team = person([role({ permissions: { assign: "team" } })]);
  assert.deepEqual(
    ["me", "mate", "stranger"].map((id) => reaches(team, "assign", id)),
    [true, true, false],
  );
  assert.deepEqual(
    ["me", "mate", "stranger"].map((id) => reaches(team, "calendar", id)),
    [true, false, false],
  );
  assert.equal(reaches(person([], { admin: true }), "users", "stranger"), true);
  assert.equal(permission(person([], { admin: true }), "erase"), true);
});

test("the starting roles are valid and do what their names say", () => {
  for (const { rules } of STARTING_ROLES) assert.deepEqual(roleRules.parse(rules), rules);
  const [agent, lead, assistant] = STARTING_ROLES.map(({ rules }) => person([rules]));
  assert.equal(may(agent, "contact", "read", RECORDS.teams), false);
  assert.equal(may(agent, "property", "read", RECORDS.foreign), true);
  assert.equal(may(agent, "property", "edit", RECORDS.foreign), false);
  assert.equal(may(lead, "contact", "edit", RECORDS.teams), true);
  assert.equal(may(lead, "contact", "read", RECORDS.foreign), false);
  assert.equal(may(assistant, "lead", "edit", RECORDS.teams), true);
  assert.equal(may(assistant, "lead", "delete", RECORDS.mine), false);
  assert.equal(permission(assistant, "export"), false);
});
