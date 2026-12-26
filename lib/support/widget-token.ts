// Server only. The signed tokens of the public chat, each purpose with its own key so none passes as another.
import { createHash, createHmac, timingSafeEqual } from "node:crypto";
import { settings } from "@/lib/settings/env";

export type TokenPurpose = "support-widget" | "support-widget-resume" | "support-widget-continue";
export type TokenClaims = { k: string; sub: string; exp: number };

/** How far back a visitor can come back to a conversation, in this browser or from an emailed link. */
export const HISTORY_DAYS = 30;
export const HISTORY_MS = HISTORY_DAYS * 86_400_000;

function secret(purpose: TokenPurpose) {
  return createHash("sha256").update(`${purpose}:${settings().APP_SECRET}`).digest();
}

export function signToken(claims: TokenClaims, purpose: TokenPurpose) {
  const body = Buffer.from(JSON.stringify(claims)).toString("base64url");
  return `${body}.${createHmac("sha256", secret(purpose)).update(body).digest("base64url")}`;
}

export function verifyToken(token: string | null | undefined, purpose: TokenPurpose, now: number): TokenClaims | null {
  const [body, sig] = (token ?? "").split(".");
  if (!body || !sig) return null;
  const expected = createHmac("sha256", secret(purpose)).update(body).digest();
  const given = Buffer.from(sig, "base64url");
  if (given.length !== expected.length || !timingSafeEqual(given, expected)) return null;
  try {
    const claims = JSON.parse(Buffer.from(body, "base64url").toString("utf8")) as TokenClaims;
    return typeof claims.k === "string" && typeof claims.sub === "string" && claims.exp > now ? claims : null;
  } catch {
    return null;
  }
}

/** The address emailed with a reply. The token rides after the #, which browsers do not send to servers or log there. */
export function continuePath(key: string, ticketId: string, now = Date.now()) {
  return `/widget/continue/${key}#${signToken({ k: key, sub: `ticket:${ticketId}`, exp: now + HISTORY_MS }, "support-widget-continue")}`;
}
