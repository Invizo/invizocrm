/**
 * Sign-in through the browser for AI apps: this installation issues the tokens for its own address for AI apps.
 * The sign-in library does the protocol. This file holds what is ours: which address, which scopes, which workspace
 * an agreement belongs to, and that nothing is registered or agreed except through our own pages.
 */
import { cimd } from "@better-auth/cimd";
import { fetchClientMetadataResource } from "@better-auth/cimd/node";
import { mcp } from "@better-auth/mcp";
import { APIError } from "better-auth/api";
import { jwt } from "better-auth/plugins";
import { systemDb } from "@/lib/db";
import { appAddress } from "@/lib/settings/address";
import { settings } from "@/lib/settings/env";

/** What an app may ask for. Reading is always part of a connection. Changing is the person's choice. */
export const SCOPES = { read: "crm.read", change: "crm.write", stay: "offline_access" } as const;
const ALL_SCOPES = Object.values(SCOPES);

/** The address of the endpoint, which is also the name tokens are issued for. */
export const mcpAddress = (): string => appAddress("/mcp");
/** The name of this installation as the one who issues tokens. */
export const issuerAddress = (): string => new URL(settings().APP_URL).origin;
/** The page a person agrees on. */
export const AGREE_PAGE = "/connect-app";
/** The claim of a token that names the workspace the person agreed for. */
export const WORKSPACE_CLAIM = "workspace_id";

/**
 * The protocol wants an address with https, or one of this computer. An installation reached by plain http on a
 * network has keys only, and the page under Developers says so.
 */
export function appSignInOn(): boolean {
  const url = new URL(settings().APP_URL);
  return url.protocol === "https:" || (url.protocol === "http:" && THIS_COMPUTER.has(url.hostname));
}
const THIS_COMPUTER = new Set(["localhost", "127.0.0.1", "[::1]"]);

/** Addresses of the library that the outside world may call. Everything else of it is reached through our own code. */
const OPEN_PATHS = new Set(["/oauth2/authorize", "/oauth2/token", "/oauth2/revoke", "/jwks"]);
/** True for a path of the app sign-in that must not be called over HTTP. */
export const closedPath = (path: string): boolean =>
  (path.startsWith("/oauth2/") || path.startsWith("/admin/oauth2/") || path === "/token") && !OPEN_PATHS.has(path);

type SessionRow = Record<string, unknown> | undefined;

/**
 * The workspace a session is in: the one it last opened, or the person's first. The same choice as buildContext in
 * lib/access/context.ts makes for the pages, so an agreement is stored for the workspace the page names.
 */
async function openMembership(userId: string | undefined, session: SessionRow) {
  if (!userId) return undefined;
  const only = typeof session?.onlyWorkspaceId === "string" ? session.onlyWorkspaceId : undefined;
  const memberships = await systemDb().membership.findMany({
    where: { userId, deactivatedAt: null, workspaceId: only },
    orderBy: { createdAt: "asc" },
    select: { workspaceId: true, kind: true },
  });
  return memberships.find((entry) => entry.workspaceId === session?.workspaceId) ?? memberships[0];
}

const isAdmin = async (userId: string | undefined, session: SessionRow): Promise<boolean> =>
  (await openMembership(userId, session))?.kind === "ADMIN";

/** How the documents that apps publish about themselves are fetched. Tests put a stand-in here. */
export const clientDocuments: { fetch: typeof fetchClientMetadataResource } = { fetch: fetchClientMetadataResource };

/** The plugins of the sign-in library, or none where the address does not allow it. */
export function appSignInPlugins() {
  if (!appSignInOn()) return [];
  const resource = mcpAddress();
  return [
    // Signs the tokens. Its own address that turns a browser session into a token is closed, see closedPath.
    jwt({ disableSettingJwtHeader: true, jwt: { issuer: issuerAddress() } }),
    mcp({
      resource,
      resources: [{ identifier: resource, name: "InvizoCRM", allowedScopes: ALL_SCOPES }],
      loginPage: "/sign-in",
      consentPage: AGREE_PAGE,
      scopes: ALL_SCOPES,
      // An app always acts for a person who agreed. There is no sign-in of an app by itself.
      grantTypes: ["authorization_code", "refresh_token"],
      clientRegistrationDefaultScopes: ALL_SCOPES,
      clientRegistrationAllowedScopes: ALL_SCOPES,
      postLogin: {
        page: AGREE_PAGE,
        shouldRedirect: async () => false,
        // An agreement counts for the workspace that is open in the session, and for no other.
        consentReferenceId: async ({ user, session }) => {
          const workspaceId = (await openMembership(user.id, session))?.workspaceId;
          if (!workspaceId)
            throw new APIError("BAD_REQUEST", { error: "access_denied", error_description: "This person has no workspace." });
          return workspaceId;
        },
      },
      customAccessTokenClaims: async ({ referenceId }) => (referenceId ? { [WORKSPACE_CLAIM]: referenceId } : {}),
      // An app registered by hand belongs to the workspace of the admin who registered it.
      clientReference: async ({ user, session }) => (await openMembership(user?.id, session))?.workspaceId,
      clientPrivileges: async ({ action, user, session }) => action === "create" && isAdmin(user?.id, session),
      resourcePrivileges: async ({ action, user, session }) => action === "link" && isAdmin(user?.id, session),
    }),
    // Apps that publish a document about themselves at their own address need no registration here.
    cimd({ fetchClientMetadataResource: (input, init) => clientDocuments.fetch(input, init), metadataProfile: "mcp-2026-07-28" }),
  ];
}
