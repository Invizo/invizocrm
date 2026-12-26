import type { MemberKind, SupportLevel } from "@prisma/client";

export type { SupportLevel };

export type SupportPermissions = {
  level: SupportLevel;
  /** Read and reply to every conversation; without it only own and unassigned ones. */
  handleAny: boolean;
  /** Give a conversation to another agent, or take one away from them. */
  assignOthers: boolean;
  editMacros: boolean;
  editHelp: boolean;
  editBotSources: boolean;
  /** Bot profile, switch and model consent. */
  editBot: boolean;
  viewWidget: boolean;
  editWidget: boolean;
  /** Settings, routing and capacity. */
  editSettings: boolean;
  /** Add, rename and archive websites, and choose who is responsible for each. */
  manageWebsites: boolean;
  /** Give and remove support access, change levels and capacity. */
  manageTeam: boolean;
  viewWorkload: boolean;
  /** Juniors pass work up; the others receive it. */
  escalate: boolean;
  takeEscalated: boolean;
};

const MANAGER: SupportPermissions = {
  level: "manager",
  handleAny: true,
  assignOthers: true,
  editMacros: true,
  editHelp: true,
  editBotSources: true,
  editBot: true,
  viewWidget: true,
  editWidget: true,
  editSettings: true,
  manageWebsites: true,
  manageTeam: true,
  viewWorkload: true,
  escalate: false,
  takeEscalated: true,
};

const AGENT: SupportPermissions = {
  ...MANAGER,
  level: "agent",
  editBot: false,
  editWidget: false,
  editSettings: false,
  manageWebsites: false,
  manageTeam: false,
};

const JUNIOR: SupportPermissions = {
  level: "junior",
  handleAny: false,
  assignOthers: false,
  editMacros: false,
  editHelp: false,
  editBotSources: false,
  editBot: false,
  viewWidget: false,
  editWidget: false,
  editSettings: false,
  manageWebsites: false,
  manageTeam: false,
  viewWorkload: false,
  escalate: true,
  takeEscalated: false,
};

const SETS: Record<SupportLevel, SupportPermissions> = { manager: MANAGER, agent: AGENT, junior: JUNIOR };

/** What decides a person's place in support: the level set on the membership, and whether they run the workspace. */
export type SupportMembership = { kind: MemberKind; supportLevel: SupportLevel | null };

/** Admins are always managers. Null means the person does not work in support at all. */
export const levelOfMember = (member: SupportMembership): SupportLevel | null =>
  member.kind === "ADMIN" ? "manager" : member.supportLevel;

export type BooleanPermission = {
  [K in keyof SupportPermissions]: SupportPermissions[K] extends boolean ? K : never;
}[keyof SupportPermissions];

/** A workspace's own choices per role: only the capabilities it set differently from the built-in set. */
export type RoleOverrides = Partial<Record<SupportLevel, Partial<Record<BooleanPermission, boolean>>>>;

/**
 * The one place a support level turns into what it may do; routes and pages ask this, never the level.
 * `custom` is the workspace's own table; server code gets it through `supportPermissionsFor`. Admins hold everything
 * whatever a workspace chose, so nobody can lock the workspace out.
 */
export function supportPermissions(
  level: SupportLevel | null | undefined,
  isAdmin = false,
  custom?: RoleOverrides,
): SupportPermissions {
  if (isAdmin) return MANAGER;
  const set = SETS[level ?? "junior"];
  const changes = level ? custom?.[level] : undefined;
  return changes ? { ...set, ...changes } : set;
}

export const SUPPORT_LEVELS = ["manager", "agent", "junior"] as const satisfies readonly SupportLevel[];

export type CapabilityGroup = "conversations" | "content" | "setup";

/**
 * The rows of "What each level can do", least to most powerful. Every boolean permission has a row (a test checks it),
 * so the table cannot fall behind what the server enforces. `replyOwn` is what every support level may always do.
 */
export const CAPABILITY_ROWS: readonly { key: BooleanPermission | "replyOwn"; group: CapabilityGroup; label: string }[] = [
  { key: "replyOwn", group: "conversations", label: "Reply to their own and unassigned conversations, add notes and tags" },
  { key: "escalate", group: "conversations", label: "Pass a conversation up to an agent or a manager" },
  { key: "handleAny", group: "conversations", label: "Read and reply to every conversation" },
  { key: "takeEscalated", group: "conversations", label: "Receive escalated conversations" },
  { key: "assignOthers", group: "conversations", label: "Assign conversations to other people" },
  { key: "editMacros", group: "content", label: "Edit saved replies" },
  { key: "editHelp", group: "content", label: "Write and publish help articles" },
  { key: "editBotSources", group: "content", label: "Edit what the chatbot learns from" },
  { key: "viewWidget", group: "setup", label: "See the chat window setup" },
  { key: "viewWorkload", group: "setup", label: "See the team and its workload" },
  { key: "editBot", group: "content", label: "Change the chatbot's profile and switch it on or off" },
  { key: "editWidget", group: "setup", label: "Change the chat window" },
  { key: "editSettings", group: "setup", label: "Change support settings and routing" },
  { key: "manageWebsites", group: "setup", label: "Add, rename and archive websites and choose who is responsible" },
  { key: "manageTeam", group: "setup", label: "Give and remove support access, change levels and capacity" },
];

const PERMISSION_KEYS = CAPABILITY_ROWS.flatMap((row) => (row.key === "replyOwn" ? [] : [row.key]));

export const builtInPermissions = (level: SupportLevel): SupportPermissions => SETS[level];

/** Keeps only known levels and capabilities, and only the values that differ from the built-in set. Anything else in the input is dropped. */
export function cleanOverrides(input: unknown): RoleOverrides {
  const out: RoleOverrides = {};
  if (!input || typeof input !== "object") return out;
  for (const level of SUPPORT_LEVELS) {
    const given = (input as Record<string, unknown>)[level];
    if (!given || typeof given !== "object") continue;
    const kept: Partial<Record<BooleanPermission, boolean>> = {};
    for (const key of PERMISSION_KEYS) {
      const value = (given as Record<string, unknown>)[key];
      if (typeof value === "boolean" && value !== SETS[level][key]) kept[key] = value;
    }
    if (Object.keys(kept).length) out[level] = kept;
  }
  return out;
}

/** The capability table: one row per capability with what each of the three levels may do in this workspace, and whether that is its own choice. */
export function roleCapabilities(custom?: RoleOverrides) {
  return CAPABILITY_ROWS.map((row) => ({
    key: row.key,
    group: row.group,
    label: row.label,
    ...(Object.fromEntries(
      SUPPORT_LEVELS.map((level) => [
        level,
        row.key === "replyOwn" ? true : (custom?.[level]?.[row.key] ?? SETS[level][row.key]),
      ]),
    ) as Record<SupportLevel, boolean>),
    builtIn: Object.fromEntries(
      SUPPORT_LEVELS.map((level) => [level, row.key === "replyOwn" ? true : SETS[level][row.key]]),
    ) as Record<SupportLevel, boolean>,
  }));
}

/** Which capability opens each support page besides the inbox and Websites, which every support member has. */
export const SUPPORT_PAGE_ACCESS: Record<string, (permissions: SupportPermissions) => boolean> = {
  "/support/chatbot": (permissions) => permissions.editBot || permissions.editBotSources,
  "/support/review": (permissions) => permissions.editBot,
  "/support/help": (permissions) => permissions.editHelp,
  "/support/team": (permissions) => permissions.viewWorkload,
  "/settings/support": (permissions) => permissions.editSettings || permissions.editMacros,
};

export type WebsiteSection = "overview" | "people" | "bot" | "help" | "widget" | "settings";

/** A website's Manage address, or one of its sections. Overview is the address itself. */
export const websitePath = (websiteId: number, section: WebsiteSection = "overview") =>
  `/support/websites/${websiteId}${section === "overview" ? "" : `/${section}`}`;

const SECTION_ACCESS: readonly {
  id: Exclude<WebsiteSection, "overview">;
  label: string;
  opens: (permissions: SupportPermissions) => boolean;
}[] = [
  { id: "people", label: "People", opens: (p) => p.manageWebsites },
  { id: "bot", label: "Chatbot", opens: (p) => p.editBot || p.editBotSources },
  { id: "help", label: "Help center", opens: (p) => p.editHelp },
  { id: "widget", label: "Chat window", opens: (p) => p.viewWidget || p.editWidget },
  { id: "settings", label: "Settings", opens: (p) => p.editSettings || p.editMacros },
];

/**
 * The sections of a website's Manage page this member may open, in order. The page, its guards, the card's Manage
 * link and the old addresses' redirects all ask this. Empty means no Manage page for them.
 */
export function websiteSections(
  permissions: SupportPermissions,
  website: { id: number; archived: boolean },
): { id: WebsiteSection; label: string; href: string }[] {
  const overview = { id: "overview" as const, label: "Overview", href: websitePath(website.id) };
  // An archived website has nothing running to set up; only restoring it is left, which is on Overview.
  if (website.archived) return permissions.manageWebsites ? [overview] : [];
  const open = SECTION_ACCESS.filter((section) => section.opens(permissions)).map((section) => ({
    id: section.id,
    label: section.label,
    href: websitePath(website.id, section.id),
  }));
  return open.length ? [overview, ...open] : [];
}

/** The gated support pages this member may open; the navigation and the shell show and allow exactly these. */
export function openSupportPages(permissions: SupportPermissions) {
  return Object.keys(SUPPORT_PAGE_ACCESS).filter((href) => SUPPORT_PAGE_ACCESS[href](permissions));
}

export const canOpenSupportPage = (permissions: SupportPermissions, href: string) =>
  SUPPORT_PAGE_ACCESS[href]?.(permissions) ?? true;

export const SUPPORT_LEVEL_LABELS: Record<SupportLevel, string> = { manager: "Manager", agent: "Agent", junior: "Junior" };

export const DEFAULT_CAPACITY: Record<SupportLevel, number> = { manager: 5, agent: 5, junior: 3 };
export const MAX_CAPACITY = 20;

export function capacityFor(level: SupportLevel, custom: number | null | undefined) {
  return custom ?? DEFAULT_CAPACITY[level];
}

export const ESCALATED_TAG = "escalated";
/** How the note of a passed conversation starts, so the inbox can put it first. */
export const passedOnText = (from: string, level: "agent" | "manager", note: string) =>
  `${from} passed this to ${level === "manager" ? "a manager" : "an agent"}: ${note}`;
export const PASSED_ON = / passed this to an? (agent|manager): /;
/** Set when a visitor asked for a person. */
export const HANDED_OFF_TAG = "handed-off";

type Conversation = { assigneeId: string | null; tags: readonly string[] };

/** Junior agents work on their own and unassigned conversations; an escalated one is no longer theirs to take. */
export function canHandle(perms: SupportPermissions, userId: string, ticket: Conversation) {
  if (perms.handleAny) return true;
  if (ticket.assigneeId === userId) return true;
  return ticket.assigneeId === null && !ticket.tags.includes(ESCALATED_TAG);
}

/** Whoever may work on a conversation may also mark it as solved. */
export const canClose = canHandle;
