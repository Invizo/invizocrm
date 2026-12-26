import { createHash, randomBytes } from "node:crypto";
import { mcpAddress } from "@/lib/apps/provider";
import { handleAuth } from "@/lib/auth/handle";
import { settings } from "@/lib/settings/env";
import type { Browser } from "@/tests/support/browser";

/** The secret an app keeps for one sign-in, and what it shows of it at the start (PKCE). */
export function proofPair(): { verifier: string; challenge: string } {
  const verifier = randomBytes(32).toString("base64url");
  return { verifier, challenge: createHash("sha256").update(verifier).digest("base64url") };
}

export type Ask = {
  clientId: string;
  returnAddress: string;
  challenge: string;
  scope?: string;
  state?: string;
  /** What the token is asked for. Null leaves it out. */
  resource?: string | null;
};

/** The address an app sends a person's browser to. */
export function askAddress({ clientId, returnAddress, challenge, scope, state = "s-1", resource }: Ask): string {
  const query = new URLSearchParams({
    ...{ response_type: "code", client_id: clientId, redirect_uri: returnAddress, state },
    ...{ code_challenge: challenge, code_challenge_method: "S256", scope: scope ?? "crm.read crm.write offline_access" },
  });
  if (resource !== null) query.set("resource", resource ?? mcpAddress());
  return `/oauth2/authorize?${query}`;
}

/** Opens the address in a person's browser and says where the sign-in library sends them. */
export async function sendPerson(browser: Browser, ask: Ask): Promise<{ status: number; to: URL | null; query: string }> {
  const { status, location } = await browser.open(askAddress(ask));
  const to = location ? new URL(location, settings().APP_URL) : null;
  return { status, to, query: to ? to.search.slice(1) : "" };
}

export type Tokens = { status: number; data: Record<string, unknown>; access: string; refresh: string };

/** What an app's own server sends to fetch tokens: a form, without any browser session. */
export async function fetchTokens(form: Record<string, string>, headers: Record<string, string> = {}): Promise<Tokens> {
  const response = await handleAuth(
    new Request(`${settings().APP_URL}/api/auth/oauth2/token`, {
      method: "POST",
      headers: { "content-type": "application/x-www-form-urlencoded", "x-forwarded-for": "203.0.113.9", ...headers },
      body: new URLSearchParams(form).toString(),
    }),
  );
  const text = await response.text();
  const data = text ? (JSON.parse(text) as Record<string, unknown>) : {};
  return { status: response.status, data, access: String(data.access_token ?? ""), refresh: String(data.refresh_token ?? "") };
}

/** The code in the address a person comes back to the app with. */
export const codeIn = (address: string): string => new URL(address).searchParams.get("code") ?? "";
