import assert from "node:assert/strict";
import test from "node:test";
import {
  CAPABILITY_ROWS,
  canHandle,
  canOpenSupportPage,
  capacityFor,
  cleanOverrides,
  openSupportPages,
  websitePath,
  websiteSections,
  roleCapabilities,
  supportPermissions,
  levelOfMember,
} from "@/lib/support/permissions";

test("an admin and a manager hold every support permission", () => {
  for (const [role, p] of [
    ["admin", supportPermissions(null, true)],
    ["admin with a lower level", supportPermissions("junior", true)],
    ["manager", supportPermissions("manager")],
  ] as const) {
    assert.equal(p.level, "manager", role);
    for (const key of [
      "handleAny",
      "assignOthers",
      "editMacros",
      "editHelp",
      "editBotSources",
      "editBot",
      "viewWidget",
      "editWidget",
      "editSettings",
      "manageWebsites",
      "manageTeam",
      "viewWorkload",
      "takeEscalated",
    ] as const)
      assert.equal(p[key], true, `${role} ${key}`);
    assert.equal(p.escalate, false, role);
  }
});

test("an agent works every conversation but changes no settings", () => {
  const p = supportPermissions("agent");
  assert.equal(p.level, "agent");
  for (const key of [
    "handleAny",
    "assignOthers",
    "editMacros",
    "editHelp",
    "editBotSources",
    "viewWidget",
    "viewWorkload",
    "takeEscalated",
  ] as const)
    assert.equal(p[key], true, key);
  for (const key of ["editSettings", "manageWebsites", "manageTeam", "editWidget", "editBot", "escalate"] as const)
    assert.equal(p[key], false, key);
});

test("junior support may only reply, note, tag and escalate", () => {
  const p = supportPermissions("junior");
  assert.equal(p.level, "junior");
  assert.equal(p.escalate, true);
  for (const key of [
    "handleAny",
    "assignOthers",
    "editMacros",
    "editHelp",
    "editBotSources",
    "editBot",
    "viewWidget",
    "editWidget",
    "editSettings",
    "manageWebsites",
    "manageTeam",
    "viewWorkload",
    "takeEscalated",
  ] as const)
    assert.equal(p[key], false, key);
});

test("a member without a level gets the least, and an admin counts as a manager", () => {
  assert.deepEqual(supportPermissions(null), supportPermissions("junior"));
  assert.deepEqual(
    supportPermissions(null, false, { junior: { handleAny: true } }),
    supportPermissions("junior"),
    "what a workspace gives its juniors is not given to people outside support",
  );
  assert.equal(levelOfMember({ kind: "ADMIN", supportLevel: null }), "manager");
  assert.equal(levelOfMember({ kind: "ADMIN", supportLevel: "junior" }), "manager");
  assert.equal(levelOfMember({ kind: "REGULAR", supportLevel: "junior" }), "junior");
  assert.equal(levelOfMember({ kind: "REGULAR", supportLevel: null }), null);
});

test("a junior handles own and unassigned conversations, not other people's or escalated ones", () => {
  const junior = supportPermissions("junior");
  assert.equal(canHandle(junior, "j", { assigneeId: "j", tags: [] }), true);
  assert.equal(canHandle(junior, "j", { assigneeId: null, tags: [] }), true);
  assert.equal(canHandle(junior, "j", { assigneeId: "other", tags: [] }), false);
  assert.equal(canHandle(junior, "j", { assigneeId: null, tags: ["escalated"] }), false);
  assert.equal(canHandle(supportPermissions("agent"), "t", { assigneeId: "other", tags: ["escalated"] }), true);
});

test("capacity falls back to the default of the level", () => {
  assert.equal(capacityFor("junior", null), 3);
  assert.equal(capacityFor("agent", undefined), 5);
  assert.equal(capacityFor("manager", null), 5);
  assert.equal(capacityFor("agent", 8), 8);
  assert.equal(capacityFor("junior", 0), 0);
});

test("each refused action: who the support routes turn away", () => {
  const refused = (
    role: "agent" | "junior",
    action:
      | "assignOthers"
      | "editSettings"
      | "editBot"
      | "editBotSources"
      | "editWidget"
      | "viewWidget"
      | "editHelp"
      | "editMacros"
      | "viewWorkload",
  ) => !supportPermissions(role)[action];
  // An agent: settings, routing and capacity, the chatbot profile and the widget.
  assert.deepEqual(
    ["editSettings", "editBot", "editWidget"].map((a) => refused("agent", a as "editSettings")),
    [true, true, true],
  );
  // A junior: everything outside their own conversations.
  for (const action of [
    "assignOthers",
    "editSettings",
    "editBot",
    "editBotSources",
    "editWidget",
    "viewWidget",
    "editHelp",
    "editMacros",
    "viewWorkload",
  ] as const)
    assert.equal(refused("junior", action), true, action);
});

test("the capability table has a row for every permission and shows what each role is allowed", () => {
  const manager = supportPermissions("manager");
  const booleans = Object.entries(manager)
    .filter(([, value]) => typeof value === "boolean")
    .map(([key]) => key);
  const rowKeys = CAPABILITY_ROWS.map((row) => row.key as string);
  assert.deepEqual(
    booleans.filter((key) => !rowKeys.includes(key)),
    [],
    "a permission without a row would be enforced but never shown",
  );
  assert.equal(new Set(rowKeys).size, rowKeys.length, "no capability is listed twice");

  const table = roleCapabilities();
  const sets = { manager, agent: supportPermissions("agent"), junior: supportPermissions("junior") };
  CAPABILITY_ROWS.forEach((row, index) => {
    for (const level of ["manager", "agent", "junior"] as const)
      assert.equal(table[index][level], row.key === "replyOwn" ? true : sets[level][row.key], `${row.key} for ${level}`);
  });
  const allowed = (level: "manager" | "agent" | "junior") => table.filter((row) => row[level]).length;
  assert.deepEqual([allowed("junior"), allowed("agent"), allowed("manager")], [2, 9, 14]);
});

test("a workspace's own table changes the level it names and no other", () => {
  const custom = { junior: { editHelp: true, escalate: false }, agent: { viewWorkload: false } };
  const junior = supportPermissions("junior", false, custom);
  assert.deepEqual(
    [junior.editHelp, junior.escalate, junior.handleAny, junior.level],
    [true, false, false, "junior"],
    "only the ticked capabilities change; the level stays",
  );
  const agent = supportPermissions("agent", false, custom);
  assert.deepEqual([agent.viewWorkload, agent.editHelp], [false, true]);
  assert.deepEqual(
    supportPermissions("manager", false, custom),
    supportPermissions("manager"),
    "the manager column was not changed",
  );
  assert.deepEqual(supportPermissions("junior", false, {}), supportPermissions("junior"));
});

test("admins keep everything whatever the Manager column says", () => {
  const custom = { manager: { manageTeam: false, editSettings: false, handleAny: false } };
  const lead = supportPermissions("manager", false, custom);
  assert.deepEqual([lead.manageTeam, lead.editSettings, lead.handleAny], [false, false, false]);
  for (const level of ["manager", "agent", "junior", null] as const)
    assert.deepEqual(supportPermissions(level, true, custom), supportPermissions(null, true), `an admin with level ${level}`);
});

test("only known roles and capabilities that differ from the built-in set are kept", () => {
  assert.deepEqual(
    cleanOverrides({
      junior: {
        editHelp: true,
        escalate: true,
        handleAny: false,
        level: "manager",
        replyOwn: false,
        isAdmin: true,
        editBot: "yes",
      },
      owner: { manageTeam: true },
      agent: {},
      manager: null,
    }),
    { junior: { editHelp: true } },
  );
  for (const junk of [null, undefined, "x", 7, []]) assert.deepEqual(cleanOverrides(junk), {});
  const table = roleCapabilities({ junior: { editHelp: true } });
  const row = table.find((entry) => entry.key === "editHelp")!;
  assert.deepEqual(
    [row.junior, row.builtIn.junior, row.agent, row.builtIn.agent],
    [true, false, true, true],
    "the table shows the workspace's choice next to the built-in one",
  );
  assert.deepEqual(
    table.find((entry) => entry.key === "replyOwn"),
    {
      key: "replyOwn",
      group: "conversations",
      label: CAPABILITY_ROWS[0].label,
      manager: true,
      agent: true,
      junior: true,
      builtIn: { manager: true, agent: true, junior: true },
    },
  );
});

test("the Team page opens by capability, and the per-website pages are no longer workspace pages", () => {
  const junior = supportPermissions("junior");
  assert.deepEqual(openSupportPages(junior), [], "a junior opens the inbox and websites only, which are never gated");
  assert.equal(canOpenSupportPage(junior, "/support/inbox"), true);
  assert.equal(canOpenSupportPage(junior, "/support/websites"), true);
  assert.deepEqual(openSupportPages(supportPermissions("agent")), [
    "/support/chatbot",
    "/support/help",
    "/support/team",
    "/settings/support",
  ]);
  assert.deepEqual(
    openSupportPages(supportPermissions("agent", false, { agent: { viewWorkload: false } })),
    ["/support/chatbot", "/support/help", "/settings/support"],
    "the Team page follows the workload capability",
  );
  assert.deepEqual(openSupportPages(supportPermissions(null, true)), [
    "/support/chatbot",
    "/support/review",
    "/support/help",
    "/support/team",
    "/settings/support",
  ]);
  assert.equal(
    canOpenSupportPage(junior, "/settings/support"),
    false,
    "the workspace settings need the settings or saved replies capability",
  );
  for (const href of ["/support/help", "/support/chatbot"]) assert.equal(canOpenSupportPage(junior, href), false, href);
});

test("the sections of a website's Manage page follow the member's capabilities", () => {
  const live = { id: 12, archived: false };
  const ids = (role: Parameters<typeof supportPermissions>[0], custom = {}, website = live) =>
    websiteSections(supportPermissions(role, false, custom), website).map((section) => section.id);
  assert.deepEqual(websiteSections(supportPermissions(null, true), live), websiteSections(supportPermissions("manager"), live));
  assert.deepEqual(ids("manager"), ["overview", "people", "bot", "help", "widget", "settings"]);
  assert.deepEqual(
    ids("agent"),
    ["overview", "bot", "help", "widget", "settings"],
    "an agent does not choose who is responsible",
  );
  assert.deepEqual(ids("junior"), [], "no section means no Manage page at all, not an empty Overview");
  assert.deepEqual(
    ids("agent", { agent: { editHelp: false } }),
    ["overview", "bot", "widget", "settings"],
    "a capability switched off on the Team page closes its section",
  );
  assert.deepEqual(
    ids("agent", { agent: { editHelp: false, editBotSources: false, viewWidget: false, editMacros: false } }),
    [],
    "closed once the capabilities of the level are unticked",
  );
  assert.deepEqual(ids("junior", { junior: { editHelp: true } }), ["overview", "help"]);
  assert.deepEqual(ids("manager", { manager: { manageWebsites: false } }), ["overview", "bot", "help", "widget", "settings"]);

  const archived = { id: 12, archived: true };
  assert.deepEqual(ids("manager", {}, archived), ["overview"], "an archived website can only be restored");
  assert.deepEqual(ids("agent", {}, archived), []);

  assert.deepEqual(
    websiteSections(supportPermissions("agent"), live).map((section) => [section.label, section.href]),
    [
      ["Overview", "/support/websites/12"],
      ["Chatbot", "/support/websites/12/bot"],
      ["Help center", "/support/websites/12/help"],
      ["Chat window", "/support/websites/12/widget"],
      ["Settings", "/support/websites/12/settings"],
    ],
  );
  assert.equal(websitePath(7, "people"), "/support/websites/7/people");
});
