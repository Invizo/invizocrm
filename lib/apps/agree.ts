/**
 * Apps that sign in through the browser: registering one by hand, what a person sees before they agree, and the
 * agreement itself. The agreement is what creates the connection, and without an open connection no token is
 * answered (lib/apps/tokens.ts). So everything the workspace decides about AI apps is checked here once more.
 */
import { verifyOAuthQueryParams } from "@better-auth/oauth-provider";
import type { OauthClient, SignInMethod } from "@prisma/client";
import { z } from "zod";
import type { CrmContext } from "@/lib/access/context";
import { requireSettings } from "@/lib/access/require";
import { mayConnect, MOST_CONNECTIONS, NO_END, readAppAccess } from "@/lib/apps/connections";
import { appSignInOn, mcpAddress, SCOPES } from "@/lib/apps/provider";
import { auth } from "@/lib/auth/server";
import { systemDb, workspaceDb, workspaceTx } from "@/lib/db";
import { SECRET_WAYS, type SecretWay } from "@/lib/apps/choices";
import { recordChange } from "@/lib/history/record";
import { ApiError, forbidden, invalid, notFound } from "@/lib/http/errors";
import { settings } from "@/lib/settings/env";

type By = Pick<CrmContext, "workspaceId" | "access" | "actor" | "user" | "workspace"> & Partial<Pick<CrmContext, "acting">>;

// ------------------------------------------------------------------------------------------------ Registered by hand

/** How an app shows that it is the registered one when it fetches tokens. */
export { SECRET_WAYS, type SecretWay };
const AUTH_METHOD = { none: "none", post: "client_secret_post", basic: "client_secret_basic" } as const;
/** Apps one workspace may register by hand. */
export const MOST_APPS = 20;

const THIS_COMPUTER = new Set(["localhost", "127.0.0.1", "[::1]"]);
/** Schemes that run or open something in the browser instead of returning to an app. */
const NEVER = new Set(["javascript:", "data:", "file:", "vbscript:", "blob:", "about:"]);

/** A return address: https, or this computer for an app that runs on it, or a scheme of the app's own. */
function returnProblem(value: string): string | null {
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    return "Write each return address in full, starting with https://.";
  }
  if (value.includes("#") || url.username || url.password) return "A return address has no part after # and no user name.";
  if (NEVER.has(url.protocol)) return "This kind of return address is not allowed.";
  if (url.protocol === "http:" && !THIS_COMPUTER.has(url.hostname))
    return "A return address needs https. Plain http works only for an app on the person's own computer.";
  return null;
}

export const appInput = z.object({
  name: z.string().trim().min(1, "Give the app a name.").max(60),
  returnAddresses: z
    .array(z.string().trim().min(1).max(400))
    .min(1, "Give at least one return address.")
    .max(5, "Five return addresses are the most.")
    .superRefine((list, issue) => {
      const problem = list.map(returnProblem).find(Boolean);
      if (problem) issue.addIssue({ code: "custom", message: problem });
    }),
  secret: z.enum(SECRET_WAYS).default("none"),
});

export type AppView = {
  clientId: string;
  name: string;
  returnAddresses: string[];
  secret: SecretWay;
  createdAt: string | null;
  /** Open connections of people in this workspace. */
  connections: number;
};

const wayOf = (client: Pick<OauthClient, "tokenEndpointAuthMethod">): SecretWay =>
  client.tokenEndpointAuthMethod === "none" ? "none" : client.tokenEndpointAuthMethod === "client_secret_post" ? "post" : "basic";

const isWeb = (address: string) => {
  const url = new URL(address);
  return url.protocol === "https:" && !THIS_COMPUTER.has(url.hostname);
};

/**
 * An admin registers an app for their workspace. The answer is the only place a secret ever appears: the database
 * keeps its hash.
 */
export async function registerApp(
  by: By,
  input: z.input<typeof appInput>,
  headers: Headers,
): Promise<{ clientId: string; clientSecret: string | null }> {
  requireSettings(by, "developers");
  if (by.acting) throw forbidden("You cannot register an app while you see the workspace as someone else.");
  if (!appSignInOn()) throw invalid("Sign-in through the browser needs an address that starts with https.");
  const { name, returnAddresses, secret } = appInput.parse(input);
  const { workspaceId } = by;
  if ((await systemDb().oauthClient.count({ where: { referenceId: workspaceId } })) >= MOST_APPS)
    throw invalid(`This workspace has ${MOST_APPS} registered apps. Remove one first.`);
  let created: { client_id: string; client_secret?: string };
  try {
    created = await auth().api.adminCreateOAuthClient({
      headers,
      body: {
        client_name: name,
        redirect_uris: returnAddresses,
        token_endpoint_auth_method: AUTH_METHOD[secret],
        grant_types: ["authorization_code", "refresh_token"],
        response_types: ["code"],
        scope: Object.values(SCOPES).join(" "),
        resources: [mcpAddress()],
        application_type: returnAddresses.every(isWeb) ? "web" : "native",
        require_pkce: true,
      },
    });
  } catch (error) {
    const said = (error as { body?: { error_description?: string; message?: string } }).body;
    throw invalid(said?.error_description ?? said?.message ?? "This app could not be registered.");
  }
  await workspaceTx(workspaceId, (db) =>
    recordChange(
      db,
      workspaceId,
      by.actor,
      "created",
      { type: "registeredApp", id: created.client_id, label: name },
      {
        returnAddresses: { from: null, to: returnAddresses.join(", ") },
      },
    ),
  );
  return { clientId: created.client_id, clientSecret: created.client_secret ?? null };
}

/** The apps this workspace registered by hand, newest first. */
export async function listApps(by: By): Promise<AppView[]> {
  requireSettings(by, "developers");
  const [clients, open] = await Promise.all([
    systemDb().oauthClient.findMany({ where: { referenceId: by.workspaceId }, orderBy: [{ createdAt: "desc" }, { id: "desc" }] }),
    workspaceDb(by.workspaceId).appConnection.groupBy({ by: ["clientId"], where: { kind: "app", endedAt: null }, _count: true }),
  ]);
  const counts = new Map(open.map((row) => [row.clientId, row._count]));
  return clients.map((client) => ({
    ...{ clientId: client.clientId, name: client.name ?? "App", returnAddresses: client.redirectUris, secret: wayOf(client) },
    ...{ createdAt: client.createdAt?.toISOString() ?? null, connections: counts.get(client.clientId) ?? 0 },
  }));
}

/** Removes a registered app. Its agreements and tokens go with it, and its connections end. */
export async function removeApp(by: By, clientId: string, now = new Date()): Promise<void> {
  requireSettings(by, "developers");
  const { workspaceId } = by;
  const client = await systemDb().oauthClient.findFirst({ where: { clientId, referenceId: workspaceId } });
  if (!client) throw notFound("This app");
  await systemDb().oauthClient.delete({ where: { id: client.id } });
  await workspaceTx(workspaceId, async (db) => {
    await db.appConnection.updateMany({
      where: { clientId, kind: "app", endedAt: null },
      data: { endedAt: now, endedById: by.user.id },
    });
    await recordChange(db, workspaceId, by.actor, "deleted", {
      type: "registeredApp",
      id: clientId,
      label: client.name ?? "App",
    });
  });
}

// ------------------------------------------------------------------------------------------------ The agreement

/** Why a person cannot agree. Each has its own words on the page. */
export type NoAgreement = "invalid" | "no_app" | "other_workspace" | "acting" | "off" | "role" | "full";

export type Agreement =
  | { state: NoAgreement }
  | {
      state: "ready";
      clientId: string;
      app: {
        name: string;
        /** The address the app is published at and proved by its document. Null for one registered by hand. */
        publishedAt: string | null;
        /** Where the person is sent after agreeing. */
        returnsTo: string;
      };
      /** The app asked to change things too. The person decides. */
      asksChange: boolean;
      /** The scopes the app asked for, as the sign-in library holds them. */
      asked: string[];
      /** An open connection of this person for this app, when they agree again. */
      connected: { id: string; mayChange: boolean } | null;
    };

const hostOf = (address: string | null | undefined): string | null => {
  try {
    const url = new URL(address ?? "");
    return url.protocol === "https:" || url.protocol === "http:" ? url.host : `${url.protocol}//`;
  } catch {
    return null;
  }
};

/**
 * What the request of an app amounts to for this person. The request arrives in the address of the page, signed by
 * the sign-in library, so nothing in it can be changed on the way.
 */
export async function readAgreement(by: By, query: string): Promise<Agreement> {
  if (!appSignInOn() || !(await verifyOAuthQueryParams(query, settings().APP_SECRET))) return { state: "invalid" };
  const asked = new URLSearchParams(query);
  const clientId = asked.get("client_id") ?? "";
  const client = clientId ? await systemDb().oauthClient.findUnique({ where: { clientId } }) : null;
  if (!client || client.disabled) return { state: "no_app" };
  // An app registered by hand works for the workspace that registered it.
  if (client.referenceId && client.referenceId !== by.workspaceId) return { state: "other_workspace" };
  if (by.acting) return { state: "acting" };
  const access = await readAppAccess(by.workspaceId);
  if (!access.allowed) return { state: "off" };
  if (!(await mayConnect(by, access))) return { state: "role" };
  const mine = await workspaceDb(by.workspaceId).appConnection.findMany({
    where: { userId: by.user.id, endedAt: null, expiresAt: { gt: new Date() } },
    select: { id: true, kind: true, clientId: true, mayChange: true },
  });
  const connected = mine.find((row) => row.kind === "app" && row.clientId === clientId) ?? null;
  if (!connected && mine.length >= MOST_CONNECTIONS) return { state: "full" };
  const scopes = (asked.get("scope") ?? "").split(" ").filter(Boolean);
  return {
    state: "ready",
    clientId,
    app: {
      name: (client.name ?? "").trim().slice(0, 60) || "An app without a name",
      publishedAt: client.clientDiscoveryId ? hostOf(clientId) : null,
      returnsTo: hostOf(asked.get("redirect_uri")) ?? "",
    },
    asksChange: scopes.includes(SCOPES.change),
    asked: scopes,
    connected: connected ? { id: connected.id, mayChange: connected.mayChange } : null,
  };
}

const REASONS: Record<NoAgreement, string> = {
  invalid: "This request is no longer valid. Start again from the app.",
  no_app: "This app is not known here.",
  other_workspace: "This app is registered for another workspace.",
  acting: "You cannot connect an app while you see the workspace as someone else.",
  off: "AI app access is not allowed for this workspace.",
  role: "You may not connect an AI app in this workspace.",
  full: `You have ${MOST_CONNECTIONS} open connections. End one first.`,
};

export const agreeInput = z.object({
  query: z.string().min(1).max(8_000),
  accept: z.boolean(),
  mayChange: z.boolean().default(false),
});

/**
 * The person's answer. A yes creates the connection, or changes the one they have, and only then tells the sign-in
 * library, which sends the person back to the app. A no sends them back with the refusal.
 */
export async function agree(
  by: By,
  input: z.input<typeof agreeInput>,
  headers: Headers,
  { method = "PASSWORD", now = new Date() }: { method?: SignInMethod; now?: Date } = {},
): Promise<{ url: string }> {
  const { query, accept, mayChange } = agreeInput.parse(input);
  const view = await readAgreement(by, query);
  const tell = async (body: { accept: boolean; scope?: string }) => {
    try {
      const { url } = await auth().api.oauth2Consent({ headers, body: { ...body, oauth_query: query } });
      return { url };
    } catch (error) {
      const said = (error as { body?: { error_description?: string } }).body?.error_description;
      throw new ApiError(400, "not_agreed", said ? `The app's request was refused: ${said}.` : REASONS.invalid);
    }
  };
  if (view.state === "invalid" || view.state === "no_app") throw invalid(REASONS[view.state]);
  if (!accept) return tell({ accept: false });
  if (view.state !== "ready") throw forbidden(REASONS[view.state]);

  const change = mayChange && view.asksChange;
  const { workspaceId } = by;
  const made = await workspaceTx(workspaceId, async (db) => {
    if (view.connected) {
      if (view.connected.mayChange === change) return null;
      const row = await db.appConnection.update({ where: { id: view.connected.id }, data: { mayChange: change } });
      const subject = { type: "appConnection", id: row.id, label: row.name };
      await recordChange(db, workspaceId, by.actor, "updated", subject, { mayChange: { from: !change, to: change } });
      return null;
    }
    const row = await db.appConnection.create({
      data: {
        ...{ workspaceId, userId: by.user.id, name: view.app.name, kind: "app", clientId: view.clientId, mayChange: change },
        ...{ method, expiresAt: NO_END },
      },
    });
    const subject = { type: "appConnection", id: row.id, label: row.name };
    await recordChange(db, workspaceId, by.actor, "created", subject, { mayChange: { from: null, to: change } });
    return row.id;
  });
  try {
    // Reading is always part of a connection. Changing is in the agreement only when the person ticked it.
    return await tell({ accept: true, scope: view.asked.filter((scope) => change || scope !== SCOPES.change).join(" ") });
  } catch (error) {
    // Nothing was agreed after all, so the new connection must not stay open.
    if (made) await workspaceDb(workspaceId).appConnection.updateMany({ where: { id: made }, data: { endedAt: now } });
    throw error;
  }
}
