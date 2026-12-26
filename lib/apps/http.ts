/**
 * The address AI apps call. In this order: where the request comes from, who calls, how often, and then the
 * protocol. Nothing about the workspace is said before the caller is known and allowed.
 */
import { createMcpHandler, originValidationResponse } from "@modelcontextprotocol/server";
import { callerOfKey, KEY_START, noteCall, overLimit, type Caller, type Refusal } from "@/lib/apps/connections";
import { mcpAddress } from "@/lib/apps/provider";
import { callerOfToken } from "@/lib/apps/tokens";
import { appServer } from "@/lib/apps/server";
import { addressOf } from "@/lib/security/rate-limit";
import { appAddress } from "@/lib/settings/address";

export { mcpAddress };
/** Where an app reads how to sign in (RFC 9728). */
export const resourceMetadataAddress = (): string => appAddress("/.well-known/oauth-protected-resource/mcp");

/** Largest request an app may send. A call is a name and a few values. */
const MOST_BYTES = 256 * 1024;

type Coded = { status: 401 | 403 | 429; code: string; message: string; wait?: number };

/** Words for a refusal. None of them says what the workspace holds. */
const REFUSALS: Record<Refusal, Coded> = {
  unknown: { status: 401, code: "invalid_token", message: "This key or token is not known here." },
  ended: { status: 401, code: "invalid_token", message: "This connection was ended." },
  expired: { status: 401, code: "invalid_token", message: "This key has passed its end date." },
  left: {
    status: 403,
    code: "access_ended",
    message: "The person behind this connection no longer has access to the workspace.",
  },
  sign_in: {
    status: 403,
    code: "sign_in_rules",
    message: "The sign-in rules of the workspace do not let this person in at the moment.",
  },
  off: { status: 403, code: "not_allowed", message: "AI app access is not allowed for this workspace." },
  role: { status: 403, code: "not_allowed", message: "AI app access is not allowed for this person." },
  address: { status: 403, code: "address_refused", message: "Calls from this network address are not allowed by the workspace." },
};

const quote = (text: string) => `"${text.replace(/["\\]/g, "")}"`;

/** An answer in the protocol's own error form, so an app can show it. */
function refuse({ status, code, message, wait }: Coded): Response {
  const headers = new Headers({ "Content-Type": "application/json", "Cache-Control": "no-store" });
  if (status === 401)
    headers.set(
      "WWW-Authenticate",
      `Bearer error=${quote(code)}, error_description=${quote(message)}, resource_metadata=${quote(resourceMetadataAddress())}`,
    );
  if (wait) headers.set("Retry-After", String(wait));
  const body = { jsonrpc: "2.0", error: { code: status === 429 ? -32029 : -32001, message, data: { code } }, id: null };
  return new Response(JSON.stringify(body), { status, headers });
}

/** Who calls: a named key, or a token of the browser sign-in. A key is only ever sent as a plain bearer. */
async function callerOf(request: Request): Promise<Caller | Coded> {
  const header = request.headers.get("authorization") ?? "";
  const [, scheme, token] = /^(Bearer|DPoP) +(\S+)$/i.exec(header.trim()) ?? [];
  if (!token) return { status: 401, code: "invalid_token", message: "Send a key or sign in to use this address." };
  const address = addressOf(request.headers);
  const isKey = token.startsWith(KEY_START) && scheme.toLowerCase() === "bearer";
  const found = isKey ? await callerOfKey(token, address) : await callerOfToken(request, address);
  return "refused" in found ? REFUSALS[found.refused] : found;
}

const handler = createMcpHandler(({ authInfo }) => appServer(authInfo!.extra!.caller as Caller), {
  maxRequestBodySize: MOST_BYTES,
  onerror: (error) => console.error("[apps] protocol error", error.message),
});

export async function answerApp(request: Request): Promise<Response> {
  const { hostname } = new URL(mcpAddress());
  // A page of another website must not reach this address through someone's browser. Apps on a computer and hosted
  // apps send no Origin. The Host header is not compared: behind a proxy it may be an inner name, and without the
  // key, which no browser adds by itself, a request gets nowhere.
  const elsewhere = originValidationResponse(request, [hostname]);
  if (elsewhere) return elsewhere;
  const caller = await callerOf(request);
  if ("status" in caller) return refuse(caller);
  const wait = await overLimit(caller.connection);
  if (wait) {
    await noteCall(caller.connection, "(over the limit)", "limited");
    return refuse({ status: 429, code: "too_many", message: `Too many calls. Try again in ${wait} seconds.`, wait });
  }
  return handler.fetch(request, {
    authInfo: { token: "", clientId: caller.connection.id, scopes: [], extra: { caller } },
  });
}
