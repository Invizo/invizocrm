import { randomBytes } from "node:crypto";
import type { ApiKey, Workspace } from "@prisma/client";
import { z } from "zod";
import type { CrmContext } from "@/lib/access/context";
import {
  mergeRoles,
  RECORD_TYPES,
  type Access,
  type RecordType,
  type RoleRules,
  type TypeRights,
} from "@/lib/access/permissions";
import { requireSettings } from "@/lib/access/require";
import { API_KEY_DAYS, API_TYPES, type ApiType } from "@/lib/api/choices";
import { hashToken } from "@/lib/auth/tokens";
import { systemDb, workspaceDb, workspaceTx } from "@/lib/db";
import { recordChange, type Actor } from "@/lib/history/record";
import { forbidden, invalid, notFound } from "@/lib/http/errors";
import { countUse, waitOf } from "@/lib/security/rate-limit";

/**
 * Keys for the agency's own tools. An admin makes a key, chooses the kinds of record it may use and whether it may
 * change them, and gives it an end date. A key works in the name of the admin who made it: the history names both,
 * and the key stops when that person is no longer an admin of the workspace. Its rights are never wider than what
 * was chosen for it, and they go through the same checks as the rights of a person.
 */

export const API_KEY_START = "invizo_api_";
export const MOST_API_KEYS = 20;
/** Requests a minute, for one key and for all keys of a workspace together. */
export const API_LIMITS = { key: 120, workspace: 600 } as const;
export const API_CALLS_KEPT_DAYS = 30;

type By = Pick<CrmContext, "workspaceId" | "access" | "actor" | "user"> & Partial<Pick<CrmContext, "acting">>;

export const apiKeyInput = z.object({
  name: z.string().trim().min(1, "Give the key a name.").max(60),
  types: z.array(z.enum(API_TYPES)).min(1, "Choose at least one kind of record.").max(API_TYPES.length),
  mayWrite: z.boolean().default(false),
  days: z.union(API_KEY_DAYS.map((days) => z.literal(days))),
});

export type ApiKeyState = "open" | "revoked" | "expired" | "owner_left";
export type ApiKeyView = {
  id: string;
  name: string;
  keyEnd: string;
  types: ApiType[];
  mayWrite: boolean;
  expiresAt: string;
  revokedAt: string | null;
  lastUsedAt: string | null;
  createdAt: string;
  /** The admin in whose name it works. */
  owner: { id: string; name: string };
  state: ApiKeyState;
};

const typesOf = (row: Pick<ApiKey, "types">): ApiType[] => API_TYPES.filter((type) => row.types.includes(type));
const subjectOf = (row: Pick<ApiKey, "id" | "name">) => ({ type: "apiKey", id: row.id, label: row.name });

/** The active admins of a workspace by id: a key works only while its maker is one of them. */
async function admins(workspaceId: string): Promise<Map<string, string>> {
  const rows = await workspaceDb(workspaceId).membership.findMany({
    where: { workspaceId, kind: "ADMIN", deactivatedAt: null },
    select: { userId: true, user: { select: { name: true } } },
  });
  return new Map(rows.map((row) => [row.userId, row.user.name]));
}

/** A new key. The answer is the only place it ever appears: the database keeps its hash and its last four characters. */
export async function createApiKey(
  by: By,
  input: z.input<typeof apiKeyInput>,
  now = new Date(),
): Promise<{ id: string; key: string }> {
  requireSettings(by, "developers");
  // The key works in the name of its maker. Nobody makes one in another person's name.
  if (by.acting) throw forbidden("You cannot make a key while you see the workspace as someone else.");
  const { name, types, mayWrite, days } = apiKeyInput.parse(input);
  const key = `${API_KEY_START}${randomBytes(32).toString("base64url")}`;
  const { workspaceId } = by;
  return workspaceTx(workspaceId, async (db) => {
    const open = await db.apiKey.count({ where: { workspaceId, revokedAt: null, expiresAt: { gt: now } } });
    if (open >= MOST_API_KEYS) throw invalid(`This workspace has ${MOST_API_KEYS} open keys. Withdraw one first.`);
    const row = await db.apiKey.create({
      data: {
        ...{ workspaceId, name, keyHash: hashToken(key), keyEnd: key.slice(-4), createdById: by.user.id },
        ...{ types: API_TYPES.filter((type) => types.includes(type)), mayWrite },
        expiresAt: new Date(now.getTime() + days * 86_400_000),
      },
    });
    await recordChange(db, workspaceId, by.actor, "created", subjectOf(row), {
      types: { from: null, to: row.types.join(", ") },
      mayWrite: { from: null, to: mayWrite },
      expiresAt: { from: null, to: row.expiresAt.toISOString().slice(0, 10) },
    });
    return { id: row.id, key };
  });
}

/** Every key of the workspace, newest first. The key itself is never part of it. */
export async function listApiKeys(by: By, now = new Date()): Promise<ApiKeyView[]> {
  requireSettings(by, "developers");
  const db = workspaceDb(by.workspaceId);
  const [rows, active] = await Promise.all([
    db.apiKey.findMany({ where: { workspaceId: by.workspaceId }, orderBy: [{ createdAt: "desc" }, { id: "desc" }] }),
    admins(by.workspaceId),
  ]);
  const names = new Map(
    (await db.user.findMany({ where: { id: { in: rows.map((row) => row.createdById) } }, select: { id: true, name: true } })).map(
      (user) => [user.id, user.name],
    ),
  );
  return rows.map((row) => ({
    ...{ id: row.id, name: row.name, keyEnd: row.keyEnd, types: typesOf(row), mayWrite: row.mayWrite },
    ...{ expiresAt: row.expiresAt.toISOString(), revokedAt: row.revokedAt?.toISOString() ?? null },
    ...{ lastUsedAt: row.lastUsedAt?.toISOString() ?? null, createdAt: row.createdAt.toISOString() },
    owner: { id: row.createdById, name: names.get(row.createdById) ?? "" },
    state: row.revokedAt ? "revoked" : row.expiresAt <= now ? "expired" : active.has(row.createdById) ? "open" : "owner_left",
  }));
}

/** Withdraws a key at once. The next request with it is refused. */
export async function revokeApiKey(by: By, id: string, now = new Date()): Promise<void> {
  requireSettings(by, "developers");
  await workspaceTx(by.workspaceId, async (db) => {
    const row = await db.apiKey.findFirst({ where: { id, workspaceId: by.workspaceId } });
    if (!row) throw notFound("This key");
    if (row.revokedAt) return;
    await db.apiKey.update({ where: { id }, data: { revokedAt: now, revokedById: by.user.id } });
    await recordChange(db, by.workspaceId, by.actor, "removed", subjectOf(row));
  });
}

const typeRights = (write: boolean, notes: boolean): TypeRights => ({
  create: write,
  read: "all",
  edit: write ? "all" : "no",
  delete: write ? "all" : "no",
  // Notes hang on a record and follow its "stream" right.
  stream: notes ? "all" : "no",
});

/** The rights of a key as a role would give them, so every check is the one a person's request goes through. */
export function rulesOfKey(key: Pick<ApiKey, "types" | "mayWrite">): RoleRules {
  const notes = key.types.includes("note");
  const records: RoleRules["records"] = {};
  for (const type of RECORD_TYPES)
    if ((key.types as string[]).includes(type) && (API_TYPES as readonly string[]).includes(type))
      records[type as RecordType] = typeRights(key.mayWrite, notes);
  return {
    records,
    // How a commission is shared is not part of the API, so no key can read it.
    permissions: { assign: "all", users: "all", calendar: "all" },
    fields: {},
  };
}

export type ApiRefusal = "unknown" | "revoked" | "expired" | "owner_left";
export type ApiCaller = {
  key: Pick<ApiKey, "id" | "name" | "workspaceId" | "mayWrite"> & { types: ApiType[] };
  by: {
    workspaceId: string;
    workspace: Workspace;
    access: Access;
    actor: Actor;
    defaultTeamId: null;
  };
};

/** The key as far as it may be used now. It is looked up by its hash, which is all the database has of it. */
export async function callerOfApiKey(key: string, now = new Date()): Promise<ApiCaller | { refused: ApiRefusal }> {
  if (!key.startsWith(API_KEY_START) || key.length > 200) return { refused: "unknown" };
  const row = await systemDb().apiKey.findUnique({ where: { keyHash: hashToken(key) }, include: { workspace: true } });
  if (!row) return { refused: "unknown" };
  if (row.revokedAt) return { refused: "revoked" };
  if (row.expiresAt <= now) return { refused: "expired" };
  const owner = (await admins(row.workspaceId)).get(row.createdById);
  if (owner === undefined) return { refused: "owner_left" };
  const access: Access = {
    userId: row.createdById,
    admin: false,
    rights: mergeRoles([rulesOfKey(row)]),
    teamIds: [],
    teamUserIds: [row.createdById],
    removeCreated: false,
  };
  return {
    key: { id: row.id, name: row.name, workspaceId: row.workspaceId, mayWrite: row.mayWrite, types: typesOf(row) },
    by: {
      workspaceId: row.workspaceId,
      workspace: row.workspace,
      access,
      // The history names the admin and the key.
      actor: { kind: "PERSON", id: row.createdById, name: owner, via: `the API key ${row.name}` },
      defaultTeamId: null,
    },
  };
}

/** Counts this request. The answer is the seconds to wait when the key or its workspace is over the limit. */
export async function overApiLimit(key: ApiCaller["key"]): Promise<number | null> {
  const names = { own: `api:key:${key.id}`, all: `api:workspace:${key.workspaceId}` };
  const [own, all] = await Promise.all([countUse(names.own, 60), countUse(names.all, 60)]);
  if (own > API_LIMITS.key) return waitOf(names.own);
  return all > API_LIMITS.workspace ? waitOf(names.all) : null;
}

/** Writes down what a key asked for, and when it was last used. Never fails the request it describes. */
export async function noteApiCall(
  key: ApiCaller["key"],
  call: { method: string; route: string; status: number },
  now = new Date(),
): Promise<void> {
  try {
    const db = workspaceDb(key.workspaceId);
    await db.apiCall.create({
      data: {
        workspaceId: key.workspaceId,
        keyId: key.id,
        method: call.method,
        route: call.route.slice(0, 40),
        status: call.status,
      },
    });
    await db.apiKey.updateMany({
      where: { id: key.id, OR: [{ lastUsedAt: null }, { lastUsedAt: { lt: new Date(now.getTime() - 60_000) } }] },
      data: { lastUsedAt: now },
    });
  } catch (error) {
    console.error(`[api] request of key ${key.id} not noted`, error instanceof Error ? error.message : error);
  }
}

export type ApiCallView = { id: string; method: string; route: string; status: number; at: string };

/** The latest requests of one key, so an admin can see what a tool did and what was refused. */
export async function listApiCalls(by: By, keyId: string): Promise<ApiCallView[]> {
  requireSettings(by, "developers");
  const db = workspaceDb(by.workspaceId);
  if (!(await db.apiKey.findFirst({ where: { id: keyId, workspaceId: by.workspaceId }, select: { id: true } })))
    throw notFound("This key");
  const calls = await db.apiCall.findMany({ where: { keyId }, orderBy: [{ createdAt: "desc" }, { id: "desc" }], take: 50 });
  return calls.map(({ id, method, route, status, createdAt }) => ({ id, method, route, status, at: createdAt.toISOString() }));
}

/** Removes requests older than the time they are kept, and request keys older than a day. Run by the worker once a day. */
export async function forgetOldApiCalls(now = new Date()): Promise<number> {
  const db = systemDb();
  await db.apiRequestKey.deleteMany({ where: { createdAt: { lt: new Date(now.getTime() - 86_400_000) } } });
  const { count } = await db.apiCall.deleteMany({
    where: { createdAt: { lt: new Date(now.getTime() - API_CALLS_KEPT_DAYS * 86_400_000) } },
  });
  return count;
}
