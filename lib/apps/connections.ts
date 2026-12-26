/**
 * Connections of outside AI apps. A connection belongs to one person and acts with that person's rights and nothing
 * more. It reads only, unless the person also allowed changes. It stops when it is ended, when its end date has
 * passed, when the person leaves the workspace, and when an admin turns AI app access off.
 */
import { randomBytes } from "node:crypto";
import type { AppConnection, SignInMethod } from "@prisma/client";
import { z } from "zod";
import { buildContext, rolesOf, type CrmContext } from "@/lib/access/context";
import { requireSettings } from "@/lib/access/require";
import { KEY_DAYS } from "@/lib/apps/choices";
import { hashToken } from "@/lib/auth/tokens";
import { systemDb, workspaceDb, workspaceTx } from "@/lib/db";
import { recordChange } from "@/lib/history/record";
import { forbidden, invalid, notFound } from "@/lib/http/errors";
import { DEFINITIONS } from "@/lib/records/definitions";
import { countUse, waitOf } from "@/lib/security/rate-limit";

/** Every key starts like this, so it is told apart from a token of the browser sign-in, and found when it leaks. */
export const KEY_START = "invizo_app_";
/** Days a key may live. A key always has an end date. */
export { KEY_DAYS };
/** Connections one person may have open at a time. */
export const MOST_CONNECTIONS = 20;
/** Calls in one minute: for one connection, and for all connections of a workspace together. */
export const LIMITS = { connection: 120, workspace: 600 } as const;
/** The end written for an app that signed in through the browser, which has none. */
export const NO_END = new Date("9999-12-31T00:00:00.000Z");
/** How long the list of calls is kept. */
export const CALLS_KEPT_DAYS = 30;

type By = Pick<CrmContext, "workspaceId" | "access" | "actor" | "user" | "workspace"> & Partial<Pick<CrmContext, "acting">>;

// ------------------------------------------------------------------------------------------------ The workspace setting

export type AppAccessView = { allowed: boolean; roleIds: string[] };
export const appAccessInput = z.object({ allowed: z.boolean(), roleIds: z.array(z.string().max(40)).max(100) });

export async function readAppAccess(workspaceId: string): Promise<AppAccessView> {
  const found = await workspaceDb(workspaceId).appAccess.findFirst({ select: { allowed: true, roleIds: true } });
  return found ?? { allowed: false, roleIds: [] };
}

/** Admins turn AI app access on or off and choose the roles that may connect an app. */
export async function saveAppAccess(by: By, input: z.infer<typeof appAccessInput>): Promise<void> {
  requireSettings(by, "developers");
  const { workspaceId } = by;
  await workspaceTx(workspaceId, async (db) => {
    const roles = await db.role.findMany({ where: { id: { in: input.roleIds } }, select: { id: true, name: true } });
    if (roles.length !== new Set(input.roleIds).size) throw invalid("One of these roles is not in this workspace.");
    const before = (await db.appAccess.findFirst()) ?? { allowed: false, roleIds: [] as string[] };
    const named = async (ids: string[]) =>
      (await db.role.findMany({ where: { id: { in: ids } }, select: { name: true }, orderBy: { name: "asc" } }))
        .map((role) => role.name)
        .join(", ") || "Everyone";
    const data = { allowed: input.allowed, roleIds: roles.map((role) => role.id) };
    await db.appAccess.upsert({ where: { workspaceId }, create: { workspaceId, ...data }, update: data });
    const changes: Record<string, { from: unknown; to: unknown }> = {};
    if (before.allowed !== data.allowed) changes.aiAppAccess = { from: before.allowed, to: data.allowed };
    const [from, to] = [await named(before.roleIds), await named(data.roleIds)];
    if (from !== to) changes.aiAppRoles = { from, to };
    if (!Object.keys(changes).length) return;
    const subject = { type: "workspace", id: workspaceId, label: "AI app access" };
    await recordChange(db, workspaceId, by.actor, "settings", subject, changes);
  });
}

/** Whether this person may connect an app now: access is on, and they are an admin or hold one of the chosen roles. */
export async function mayConnect(by: Pick<By, "workspaceId" | "access" | "workspace">, access?: AppAccessView): Promise<boolean> {
  const { allowed, roleIds } = access ?? (await readAppAccess(by.workspaceId));
  if (!allowed) return false;
  if (by.access.admin || roleIds.length === 0) return true;
  return (await rolesOf(by.workspace, by.access.userId)).some((role) => roleIds.includes(role.roleId));
}

// ------------------------------------------------------------------------------------------------ Keys

export const keyInput = z.object({
  name: z.string().trim().min(1, "Give the connection a name.").max(60),
  days: z.union(KEY_DAYS.map((days) => z.literal(days))),
  mayChange: z.boolean().default(false),
});

export type ConnectionView = {
  id: string;
  name: string;
  kind: "key" | "app";
  keyEnd: string | null;
  mayChange: boolean;
  /** The end date of a key. Null for an app that signed in through the browser: it stays until someone ends it. */
  expiresAt: string | null;
  endedAt: string | null;
  lastUsedAt: string | null;
  createdAt: string;
  /** Whose it is, for admins who see everyone's. */
  person: { id: string; name: string };
  state: "open" | "ended" | "expired";
};

const stateOf = (row: Pick<AppConnection, "endedAt" | "expiresAt">, now: Date): ConnectionView["state"] =>
  row.endedAt ? "ended" : row.expiresAt <= now ? "expired" : "open";

const viewOf = (row: AppConnection & { user: { name: string } }, now: Date): ConnectionView => ({
  ...{ id: row.id, name: row.name, kind: row.kind === "app" ? "app" : "key", keyEnd: row.keyEnd, mayChange: row.mayChange },
  ...{ expiresAt: row.kind === "app" ? null : row.expiresAt.toISOString(), endedAt: row.endedAt?.toISOString() ?? null },
  ...{ lastUsedAt: row.lastUsedAt?.toISOString() ?? null, createdAt: row.createdAt.toISOString() },
  person: { id: row.userId, name: row.user.name },
  state: stateOf(row, now),
});

const subjectOf = (row: Pick<AppConnection, "id" | "name">) => ({ type: "appConnection", id: row.id, label: row.name });

/**
 * A new named key. The answer is the only place the key ever appears: the database keeps its hash and its last four
 * characters.
 */
export async function createKey(
  by: By,
  input: z.input<typeof keyInput>,
  { method = "PASSWORD", now = new Date() }: { method?: SignInMethod; now?: Date } = {},
): Promise<{ id: string; key: string }> {
  const { name, days, mayChange } = keyInput.parse(input);
  // A key acts as the person. Nobody makes one in another person's name.
  if (by.acting) throw forbidden("You cannot connect an app while you see the workspace as someone else.");
  if (!(await mayConnect(by))) throw forbidden("You may not connect an AI app in this workspace.");
  const key = `${KEY_START}${randomBytes(32).toString("base64url")}`;
  const { workspaceId } = by;
  return workspaceTx(workspaceId, async (db) => {
    const open = await db.appConnection.count({ where: { userId: by.user.id, endedAt: null, expiresAt: { gt: now } } });
    if (open >= MOST_CONNECTIONS) throw invalid(`You have ${MOST_CONNECTIONS} open connections. End one first.`);
    const row = await db.appConnection.create({
      data: {
        ...{ workspaceId, userId: by.user.id, name, kind: "key", keyHash: hashToken(key), keyEnd: key.slice(-4), mayChange },
        method,
        expiresAt: new Date(now.getTime() + days * 86_400_000),
      },
    });
    await recordChange(db, workspaceId, by.actor, "created", subjectOf(row), {
      mayChange: { from: null, to: mayChange },
      expiresAt: { from: null, to: row.expiresAt.toISOString().slice(0, 10) },
    });
    return { id: row.id, key };
  });
}

/** A person's own connections, newest first. With `all`, an admin sees everyone's. */
export async function listConnections(by: By, options: { all?: boolean } = {}, now = new Date()): Promise<ConnectionView[]> {
  if (options.all) requireSettings(by, "developers");
  const rows = await workspaceDb(by.workspaceId).appConnection.findMany({
    where: options.all ? {} : { userId: by.user.id },
    include: { user: { select: { name: true } } },
    orderBy: [{ createdAt: "desc" }, { id: "desc" }],
    take: 500,
  });
  return rows.map((row) => viewOf(row, now));
}

/**
 * Takes back what the sign-in library holds for apps that signed in through the browser: the person's agreement and
 * the tokens. Done before a connection is marked as ended, so the app must ask the person again to come back.
 */
async function forgetAgreements(workspaceId: string, only?: { userId: string; clientId: string }): Promise<void> {
  const where = { referenceId: workspaceId, ...only };
  const db = systemDb();
  await db.$transaction([
    db.oauthAccessToken.deleteMany({ where }),
    db.oauthRefreshToken.deleteMany({ where }),
    db.oauthConsent.deleteMany({ where }),
  ]);
}

/** Ends one connection: the person's own, or anyone's for an admin. Its key or token stops at the next call. */
export async function endConnection(by: By, id: string, now = new Date()): Promise<void> {
  const { workspaceId } = by;
  const found = await workspaceDb(workspaceId).appConnection.findFirst({ where: { id } });
  if (!found || (found.userId !== by.user.id && !by.access.admin)) throw notFound("This connection");
  if (found.kind === "app" && found.clientId && !found.endedAt)
    await forgetAgreements(workspaceId, { userId: found.userId, clientId: found.clientId });
  await workspaceTx(workspaceId, async (db) => {
    const row = await db.appConnection.findFirst({ where: { id } });
    if (!row || (row.userId !== by.user.id && !by.access.admin)) throw notFound("This connection");
    if (row.endedAt) return;
    await db.appConnection.update({ where: { id }, data: { endedAt: now, endedById: by.user.id } });
    await recordChange(db, workspaceId, by.actor, "deleted", subjectOf(row));
  });
}

/** Ends every open connection of the workspace at once. */
export async function endAllConnections(by: By, now = new Date()): Promise<number> {
  requireSettings(by, "developers");
  const { workspaceId } = by;
  await forgetAgreements(workspaceId);
  return workspaceTx(workspaceId, async (db) => {
    const { count } = await db.appConnection.updateMany({
      where: { endedAt: null, expiresAt: { gt: now } },
      data: { endedAt: now, endedById: by.user.id },
    });
    const label = "AI app access";
    await recordChange(
      db,
      workspaceId,
      by.actor,
      "settings",
      { type: "workspace", id: workspaceId, label },
      {
        connectionsEnded: { from: null, to: count },
      },
    );
    return count;
  });
}

// ------------------------------------------------------------------------------------------------ A call arrives

/** Why a call is not answered. None of them tells an outsider what the workspace holds. */
export type Refusal = "unknown" | "ended" | "expired" | "left" | "sign_in" | "off" | "role" | "address";

export type Caller = {
  connection: Pick<AppConnection, "id" | "name" | "mayChange" | "workspaceId" | "userId">;
  /** The person behind the connection, with their rights as they are now. */
  context: CrmContext;
};

/** A connection as far as it may be used now, with the person's rights read again for this call. */
async function callerOf(row: AppConnection | null, address: string | null, now: Date): Promise<Caller | { refused: Refusal }> {
  if (!row) return { refused: "unknown" };
  if (row.endedAt) return { refused: "ended" };
  if (row.expiresAt <= now) return { refused: "expired" };
  // The call is treated like a fresh session of the kind the person had when they made the connection, for this
  // workspace only. So the sign-in rules count here too: allowed addresses, the second step, the company's sign-in.
  const built = await buildContext(row.userId, row.workspaceId, {
    ...{ id: "", method: row.method, onlyWorkspaceId: row.workspaceId, actingAsId: null, actingUntil: null },
    ...{ createdAt: now, lastSeenAt: now, address },
  });
  if (built.state === "address_refused") return { refused: "address" };
  if (built.state === "needs_two_step" || built.state === "company_only") return { refused: "sign_in" };
  if (built.state !== "ok" || built.context.workspaceId !== row.workspaceId) return { refused: "left" };
  const { context } = built;
  const access = await readAppAccess(row.workspaceId);
  if (!access.allowed) return { refused: "off" };
  if (!(await mayConnect(context, access))) return { refused: "role" };
  const connection = { id: row.id, name: row.name, mayChange: row.mayChange, workspaceId: row.workspaceId, userId: row.userId };
  // The history names the person and the app.
  return { connection, context: { ...context, actor: { ...context.actor, via: row.name } } };
}

/** The connection a key belongs to. The key is looked up by its hash, which is all the database has of it. */
export async function callerOfKey(
  key: string,
  address: string | null = null,
  now = new Date(),
): Promise<Caller | { refused: Refusal }> {
  if (!key.startsWith(KEY_START) || key.length > 200) return { refused: "unknown" };
  return callerOf(await systemDb().appConnection.findUnique({ where: { keyHash: hashToken(key) } }), address, now);
}

/**
 * The open connection of an app that signed in through the browser, for the person, app and workspace its token
 * names. Without one the call is refused: a token alone opens nothing.
 */
export async function callerOfApp(
  of: { workspaceId: string; userId: string; clientId: string },
  address: string | null = null,
  now = new Date(),
): Promise<Caller | { refused: Refusal }> {
  const row = await systemDb().appConnection.findFirst({
    where: { ...of, kind: "app", endedAt: null },
    orderBy: [{ createdAt: "desc" }, { id: "desc" }],
  });
  return row ? callerOf(row, address, now) : { refused: "ended" };
}

/** Counts this call. The answer is the seconds to wait when the connection or its workspace is over the limit. */
export async function overLimit(connection: Caller["connection"]): Promise<number | null> {
  const keys = { own: `app:connection:${connection.id}`, all: `app:workspace:${connection.workspaceId}` };
  const [own, all] = await Promise.all([countUse(keys.own, 60), countUse(keys.all, 60)]);
  if (own > LIMITS.connection) return waitOf(keys.own);
  return all > LIMITS.workspace ? waitOf(keys.all) : null;
}

export type CallOutcome = "ok" | "refused" | "failed" | "limited";

/** Writes down what a connection called, and when it was last used. Never fails the call it describes. */
export async function noteCall(
  connection: Caller["connection"],
  name: string,
  outcome: CallOutcome,
  record?: { type: string; id: string } | null,
  now = new Date(),
): Promise<void> {
  try {
    const db = workspaceDb(connection.workspaceId);
    await db.appCall.create({
      data: {
        ...{ workspaceId: connection.workspaceId, connectionId: connection.id, name: name.slice(0, 80), outcome },
        ...{ recordType: record?.type ?? null, recordId: record?.id ?? null, createdAt: now },
      },
    });
    // Once a minute is enough to tell when it was last used.
    await db.appConnection.updateMany({
      where: { id: connection.id, OR: [{ lastUsedAt: null }, { lastUsedAt: { lt: new Date(now.getTime() - 60_000) } }] },
      data: { lastUsedAt: now },
    });
  } catch (error) {
    console.error(`[apps] call of ${connection.id} not noted`, error instanceof Error ? error.message : error);
  }
}

export type CallView = {
  id: string;
  name: string;
  outcome: CallOutcome;
  recordType: string | null;
  recordId: string | null;
  /** The page of the record in the CRM, when it has one. */
  link: string | null;
  at: string;
};

const OTHER_PAGES: Record<string, (id: string) => string> = {
  task: () => "/tasks",
  event: () => "/calendar",
  conversation: (id) => `/support/inbox?ticket=${id}`,
};
const pageOfRecord = (type: string | null, id: string | null): string | null => {
  if (!type || !id) return null;
  const definition = Object.values(DEFINITIONS).find((one) => one.type === type);
  return definition ? `/${definition.slug}/${id}` : (OTHER_PAGES[type]?.(id) ?? null);
};

/** The latest calls of one connection: for the person it belongs to, and for admins. */
export async function listCalls(by: By, connectionId: string): Promise<CallView[]> {
  const db = workspaceDb(by.workspaceId);
  const row = await db.appConnection.findFirst({ where: { id: connectionId }, select: { userId: true } });
  if (!row || (row.userId !== by.user.id && !by.access.admin)) throw notFound("This connection");
  const calls = await db.appCall.findMany({
    where: { connectionId },
    orderBy: [{ createdAt: "desc" }, { id: "desc" }],
    take: 50,
  });
  return calls.map(({ id, name, outcome, recordType, recordId, createdAt }) => ({
    ...{ id, name, outcome: outcome as CallOutcome, recordType, recordId, link: pageOfRecord(recordType, recordId) },
    at: createdAt.toISOString(),
  }));
}

/** Removes calls older than the time they are kept. Run by the worker once a day. */
export async function forgetOldCalls(now = new Date()): Promise<number> {
  const { count } = await systemDb().appCall.deleteMany({
    where: { createdAt: { lt: new Date(now.getTime() - CALLS_KEPT_DAYS * 86_400_000) } },
  });
  return count;
}
