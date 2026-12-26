/**
 * What a person may do, with the model EspoCRM users know. Admins may do everything. Regular users get the widest
 * right of all their roles: their own, those of their teams, and the workspace's baseline role. What no role sets
 * is refused.
 *
 * Levels: "own" is assigned to the person, "team" is own and records that carry one of the person's teams, "all"
 * is every record of the workspace.
 */

export const RECORD_TYPES = [
  "lead",
  "contact",
  "company",
  "property",
  "request",
  "deal",
  "offer",
  "event",
  "task",
  "call",
] as const;
export type RecordType = (typeof RECORD_TYPES)[number];

export const LEVELS = ["no", "own", "team", "all"] as const;
export type Level = (typeof LEVELS)[number];
export const LEVEL_ACTIONS = ["read", "edit", "delete", "stream"] as const;
export type LevelAction = (typeof LEVEL_ACTIONS)[number];
export type TypeRights = { create: boolean } & Record<LevelAction, Level>;

export const REACHES = ["no", "team", "all"] as const;
export type Reach = (typeof REACHES)[number];
/** Whom the person may assign records to, whose activity and calendar they may see, whom they may mention. */
export const REACH_PERMISSIONS = ["assign", "users", "calendar", "mention"] as const;
export const SWITCH_PERMISSIONS = ["export", "massUpdate", "import", "erase", "audit", "commission"] as const;
export type ReachPermission = (typeof REACH_PERMISSIONS)[number];
export type SwitchPermission = (typeof SWITCH_PERMISSIONS)[number];
export type Permissions = Record<ReachPermission, Reach> & Record<SwitchPermission, boolean>;

export type FieldRight = { read?: boolean; edit?: boolean };
type FieldRights = Partial<Record<RecordType, Record<string, FieldRight>>>;

/** A role as an admin sets it. Whatever is missing is "not set" and leaves the decision to other roles. */
export type RoleRules = {
  records: Partial<Record<RecordType, "off" | TypeRights>>;
  permissions: Partial<Permissions>;
  fields: FieldRights;
};

const rank = (level: Level | Reach) => ["no", "own", "team", "all"].indexOf(level);
const wider = <T extends Level | Reach>(a: T, b: T): T => (rank(a) >= rank(b) ? a : b);
const narrower = (a: Level, b: Level): Level => (rank(a) <= rank(b) ? a : b);

/** Nobody can edit, delete or follow what they cannot read. */
export function atMostRead(rights: TypeRights): TypeRights {
  const { create, read } = rights;
  return {
    create,
    read,
    edit: narrower(rights.edit, read),
    delete: narrower(rights.delete, read),
    stream: narrower(rights.stream, read),
  };
}

const NOTHING: TypeRights = { create: false, read: "no", edit: "no", delete: "no", stream: "no" };
const NO_PERMISSIONS: Permissions = {
  assign: "no",
  users: "no",
  calendar: "no",
  mention: "no",
  export: false,
  massUpdate: false,
  import: false,
  erase: false,
  audit: false,
  commission: false,
};

export type Rights = { records: Record<RecordType, TypeRights>; permissions: Permissions; fields: FieldRights };

/** The widest right of several roles. A refused field stays refused until another role explicitly allows it. */
export function mergeRoles(roles: readonly RoleRules[]): Rights {
  const records = {} as Record<RecordType, TypeRights>;
  const fields: FieldRights = {};
  for (const type of RECORD_TYPES) {
    let merged = NOTHING;
    for (const role of roles) {
      const rights = role.records[type];
      if (!rights || rights === "off") continue;
      merged = {
        create: merged.create || rights.create,
        read: wider(merged.read, rights.read),
        edit: wider(merged.edit, rights.edit),
        delete: wider(merged.delete, rights.delete),
        stream: wider(merged.stream, rights.stream),
      };
    }
    records[type] = atMostRead(merged);
    for (const role of roles) {
      for (const [field, right] of Object.entries(role.fields[type] ?? {})) {
        const known = ((fields[type] ??= {})[field] ??= {});
        if (right.read !== undefined) known.read = known.read === true || right.read;
        if (right.edit !== undefined) known.edit = known.edit === true || right.edit;
      }
    }
  }
  const permissions = { ...NO_PERMISSIONS };
  for (const role of roles) {
    for (const name of REACH_PERMISSIONS) permissions[name] = wider(permissions[name], role.permissions[name] ?? "no");
    for (const name of SWITCH_PERMISSIONS) permissions[name] ||= role.permissions[name] ?? false;
  }
  return { records, permissions, fields };
}

/** One person's rights and surroundings in one workspace, read once per request. */
export type Access = {
  userId: string;
  admin: boolean;
  rights: Rights;
  /** Teams the person is in. */
  teamIds: string[];
  /** Everyone in those teams, the person included. */
  teamUserIds: string[];
  removeCreated: boolean;
};

/** What the decision needs to know about a record. `assignedIds` holds several people for types that allow it. */
export type RecordFacts = {
  assignedIds: readonly (string | null | undefined)[];
  teamIds: readonly string[];
  collaboratorIds: readonly string[];
  createdById?: string | null;
  createdAt?: Date;
};

export const REMOVE_CREATED_HOURS = 24;

export const levelOf = (access: Access, type: RecordType, action: LevelAction): Level =>
  access.admin ? "all" : access.rights.records[type][action];

export const mayCreate = (access: Access, type: RecordType): boolean => access.admin || access.rights.records[type].create;

export function may(access: Access, type: RecordType, action: LevelAction, record: RecordFacts, now = new Date()): boolean {
  const allowed = levelOf(access, type, action);
  const own = record.assignedIds.includes(access.userId);
  if (allowed === "all") return true;
  if (allowed === "team" && record.teamIds.some((id) => access.teamIds.includes(id))) return true;
  if (allowed !== "no" && own) return true;
  // Collaborators read along when they may read this type at all.
  if ((action === "read" || action === "stream") && allowed !== "no" && record.collaboratorIds.includes(access.userId))
    return true;
  return (
    action === "delete" &&
    access.removeCreated &&
    own &&
    record.createdById === access.userId &&
    record.createdAt !== undefined &&
    now.getTime() - record.createdAt.getTime() < REMOVE_CREATED_HOURS * 3_600_000 &&
    levelOf(access, type, "read") !== "no"
  );
}

/** The same decision as a database filter, for lists, search and export. */
export function readableWhere(access: Access, type: RecordType, action: "read" | "edit" | "stream" = "read") {
  const allowed = levelOf(access, type, action);
  // Several people can attend an event or work on a deal, so its people are a list. An offer goes by its deal.
  const own: { assignedToId?: string; agentIds?: { has: string } }[] = [
    ...(type === "event" ? [] : [{ assignedToId: access.userId }]),
    ...(["event", "deal", "offer"].includes(type) ? [{ agentIds: { has: access.userId } }] : []),
  ];
  if (allowed === "all") return {};
  if (allowed === "no") return { id: { in: [] as string[] } };
  return {
    OR: [
      ...own,
      ...(action === "edit" ? [] : [{ collaboratorIds: { has: access.userId } }]),
      ...(allowed === "team" && access.teamIds.length ? [{ teamIds: { hasSome: access.teamIds } }] : []),
    ],
  };
}

export const permission = <P extends keyof Permissions>(access: Access, name: P): Permissions[P] =>
  access.admin
    ? (((REACH_PERMISSIONS as readonly string[]).includes(name) ? "all" : true) as Permissions[P])
    : access.rights.permissions[name];

/** Whether a "whom" permission covers a colleague. Everyone covers themselves. */
export function reaches(access: Access, name: ReachPermission, userId: string): boolean {
  if (userId === access.userId) return true;
  const found = permission(access, name);
  return found === "all" || (found === "team" && access.teamUserIds.includes(userId));
}

/** Teams a person may put on a record. */
export const mayUseTeam = (access: Access, teamId: string): boolean =>
  permission(access, "assign") === "all" || access.teamIds.includes(teamId);

export function mayField(access: Access, type: RecordType, field: string, action: "read" | "edit"): boolean {
  if (access.admin) return true;
  const right = access.rights.fields[type]?.[field];
  return right?.read !== false && (action === "read" || right?.edit !== false);
}

/** What the interface may offer. The server checks every record again. */
export function offers(access: Access): string[] {
  const found: string[] = [];
  for (const type of RECORD_TYPES) {
    if (mayCreate(access, type)) found.push(`${type}:create`);
    for (const action of LEVEL_ACTIONS) if (levelOf(access, type, action) !== "no") found.push(`${type}:${action}`);
  }
  for (const name of [...REACH_PERMISSIONS, ...SWITCH_PERMISSIONS]) {
    const value = permission(access, name);
    if (value !== false && value !== "no") found.push(name);
  }
  return found;
}

/** True for a regular user whose roles give nothing yet. */
export const hasNoAccess = (access: Access): boolean =>
  !access.admin && RECORD_TYPES.every((type) => levelOf(access, type, "read") === "no");

export const SETTINGS_AREAS = [
  "people",
  "roles",
  "workspace",
  "signIn",
  "records",
  "pipelines",
  "websites",
  "assistant",
  "calling",
  "history",
  "jobs",
  "developers",
] as const;
export type SettingsArea = (typeof SETTINGS_AREAS)[number];

/** Settings belong to admins. The change history can also be opened by people with the audit permission. */
export const maySettings = (access: Access, area: SettingsArea): boolean =>
  access.admin || (area === "history" && permission(access, "audit"));

// ------------------------------------------------------------------------------------------ Starting roles

const same = (value: Level, extra: Partial<TypeRights> = {}): TypeRights => ({
  create: true,
  read: value,
  edit: value,
  delete: "no",
  stream: value,
  ...extra,
});
const each = (rights: TypeRights, special: Partial<Record<RecordType, TypeRights>> = {}) =>
  ({ ...Object.fromEntries(RECORD_TYPES.map((type) => [type, rights])), ...special }) as Record<RecordType, TypeRights>;

/** What a new workspace starts with. Admins change these like any other role. */
export const STARTING_ROLES: { name: string; rules: RoleRules }[] = [
  {
    name: "Agent",
    rules: {
      records: each(same("own"), {
        // The agency's shared stock: everyone knows it, the responsible agents change it.
        property: same("all", { edit: "team" }),
        company: same("all", { edit: "team" }),
        event: same("team", { edit: "own", delete: "own" }),
        task: same("own", { delete: "own" }),
      }),
      permissions: { assign: "team", users: "no", calendar: "team", mention: "all", export: true },
      fields: {},
    },
  },
  {
    name: "Team lead",
    rules: {
      records: each(same("team", { delete: "team" }), {
        property: same("all", { edit: "all", delete: "team" }),
        company: same("all", { edit: "all", delete: "team" }),
      }),
      permissions: {
        assign: "team",
        users: "team",
        calendar: "team",
        mention: "all",
        export: true,
        massUpdate: true,
        import: true,
        commission: true,
      },
      fields: {},
    },
  },
  {
    name: "Assistant",
    rules: {
      records: each(same("team"), { property: same("all", { edit: "team" }), company: same("all", { edit: "team" }) }),
      permissions: { assign: "team", users: "no", calendar: "team", mention: "all" },
      fields: {},
    },
  },
];
