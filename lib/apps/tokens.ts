/**
 * A call that carries a token of the browser sign-in. Only a token that this installation issued for its own address
 * for AI apps is accepted: signed with its key, named for this address, not yet over. The token names the person, the
 * app and the workspace. Whether the call is answered is still decided by the connection, which the person or an
 * admin can end at any time.
 */
import { requireMcpAuth } from "@better-auth/mcp";
import { callerOfApp, type Caller, type Refusal } from "@/lib/apps/connections";
import { appSignInOn, issuerAddress, mcpAddress, SCOPES, WORKSPACE_CLAIM } from "@/lib/apps/provider";
import { auth } from "@/lib/auth/server";

export async function callerOfToken(
  request: Request,
  address: string | null,
  now = new Date(),
): Promise<Caller | { refused: Refusal }> {
  if (!appSignInOn()) return { refused: "unknown" };
  let claims: Record<string, unknown> | null = null;
  const check = requireMcpAuth(
    auth(),
    async (_request, payload) => {
      claims = payload;
      return new Response(null, { status: 204 });
    },
    { resource: mcpAddress(), issuer: issuerAddress() },
  );
  // Checked against the public address: behind a proxy the request names an inner one, and a proof that an app holds
  // the key of its token is made for the address the app called.
  await check(new Request(mcpAddress(), { method: request.method, headers: request.headers }));
  if (!claims) return { refused: "unknown" };
  const { sub: userId, azp: clientId, [WORKSPACE_CLAIM]: workspaceId, scope } = claims as Record<string, unknown>;
  if (typeof userId !== "string" || typeof clientId !== "string" || typeof workspaceId !== "string")
    return { refused: "unknown" };
  const scopes = typeof scope === "string" ? scope.split(" ") : [];
  if (!scopes.includes(SCOPES.read)) return { refused: "unknown" };
  const caller = await callerOfApp({ workspaceId, userId, clientId }, address, now);
  // A token never does more than it was issued for, also when the connection itself may change things.
  if ("refused" in caller || scopes.includes(SCOPES.change)) return caller;
  return { ...caller, connection: { ...caller.connection, mayChange: false } };
}
