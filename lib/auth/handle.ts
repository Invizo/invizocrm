import { AGREE_PAGE } from "@/lib/apps/provider";
import { ADDRESS_HEADER, auth } from "@/lib/auth/server";
import { assertSameOrigin, errorResponse } from "@/lib/http/api";
import { capped, MAX_PUBLIC_JSON_BYTES } from "@/lib/http/body";
import { addressOf } from "@/lib/security/rate-limit";
import { settings } from "@/lib/settings/env";

/** The library offers many more addresses, for example to change emails or delete accounts. Only these are used. */
const OPEN = new Set([
  "/sign-in/email",
  "/sign-in/username",
  "/request-password-reset",
  "/reset-password",
  "/change-password",
  "/two-factor/enable",
  "/two-factor/disable",
  "/two-factor/send-otp",
  "/two-factor/verify-otp",
  "/two-factor/verify-totp",
  "/two-factor/verify-backup-code",
  "/company/start",
  "/company/callback",
  "/demo/start",
]);
const RESET_LINK = /^\/reset-password\/[\w-]{10,200}$/;
/**
 * The sign-in for AI apps (lib/apps/provider.ts). A browser opens the first address when an app sends a person here.
 * The others are called by the app itself, from elsewhere and without a browser session, so the rule that a request
 * must come from our own pages does not apply to them.
 */
const FROM_APPS: Record<string, "GET" | "POST"> = {
  "/oauth2/authorize": "GET",
  "/oauth2/token": "POST",
  "/oauth2/revoke": "POST",
  "/jwks": "GET",
};

function withAddress(request: Request, body: Request): Request {
  const headers = new Headers(request.headers);
  const address = addressOf(request.headers);
  headers.delete(ADDRESS_HEADER);
  if (address) headers.set(ADDRESS_HEADER, address);
  return new Request(body, { headers });
}

/**
 * A person's browser is at the start of an app's request. When the request itself is wrong, for example a return
 * address the app did not register, the library answers with data or with its own error page, which is closed here.
 * The person gets a page that says so in words. They are never sent to the address the request named.
 */
function forPeople(request: Request, answer: Response): Response {
  const here = new URL(request.url);
  const to = answer.headers.get("location");
  const wrong = to ? new URL(to, here).pathname.startsWith("/api/auth/error") : answer.status >= 400;
  if (!wrong) return answer;
  return new Response(null, { status: 302, headers: { location: `${AGREE_PAGE}?problem=request`, "cache-control": "no-store" } });
}

export async function handleAuth(request: Request): Promise<Response> {
  const path = new URL(request.url).pathname.replace(/^\/api\/auth/, "");
  const fromApp = FROM_APPS[path];
  if (fromApp) {
    if (request.method !== fromApp) return new Response(null, { status: 405, headers: { Allow: fromApp } });
    try {
      const answer = await auth().handler(withAddress(request, capped(request, MAX_PUBLIC_JSON_BYTES)));
      return path === "/oauth2/authorize" ? forPeople(request, answer) : answer;
    } catch (error) {
      return errorResponse(error);
    }
  }
  if (!OPEN.has(path) && !(request.method === "GET" && RESET_LINK.test(path)))
    return Response.json({ error: { code: "not_found", message: "Not found." } }, { status: 404 });
  // Outside demo mode this address does not exist. It opens a session without a password.
  if (path === "/demo/start" && !settings().DEMO_MODE)
    return Response.json({ error: { code: "not_found", message: "Not found." } }, { status: 404 });
  let body: Request;
  try {
    assertSameOrigin(request);
    body = capped(request, MAX_PUBLIC_JSON_BYTES);
  } catch (error) {
    return errorResponse(error);
  }
  return auth().handler(withAddress(request, body));
}
