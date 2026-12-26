import http, { type IncomingMessage, type ServerResponse } from "node:http";
import { isIPv6 } from "node:net";
import { systemDb } from "@/lib/db";
import { ApiError } from "@/lib/http/errors";
import { plainAddress } from "@/lib/security/addresses";
import { limitUse } from "@/lib/security/rate-limit";
import { settings } from "@/lib/settings/env";

/**
 * What a visitor of the demo may do. Strangers use it without an account, so everything that is not named here is
 * refused, also what is added to the product later. Reading is open except for the few addresses at the end.
 */
const ID = "[A-Za-z0-9_-]+";
const MAY: Record<string, string[]> = {
  POST: [
    "/api/auth/demo/start",
    "/api/sign-out",
    "/api/notifications",
    "/api/support/notifications",
    "/api/support/presence",
    "/api/support/mentions",
    `/api/records/${ID}`,
    `/api/records/${ID}/(?:bulk|duplicates|views)`,
    `/api/records/${ID}/${ID}/(?:notes|consent)`,
    "/api/tasks",
    "/api/events",
    `/api/events/${ID}/(?:cancel|feedback|tell)`,
    `/api/deals/${ID}/(?:move|offers|checklist)`,
    `/api/offers/${ID}/decide`,
    `/api/enquiries/${ID}`,
    `/api/leads/${ID}/convert`,
    "/api/contacts/merge",
    `/api/requests/${ID}/send(?:/preview)?`,
    `/api/schedule/${ID}/days-off`,
    "/api/templates(?:/preview)?",
    "/api/automation(?:/try)?",
    `/api/automation/${ID}/switch`,
    `/api/support/tickets/${ID}/(?:messages|typing|escalate|summary|template|person)`,
    "/api/support/tickets/bulk",
    "/api/support/macros",
    "/api/support/bot/test",
    "/api/viewing",
    "/api/appointment",
    `/api/homes/${ID}/enquiry`,
    "/api/help/feedback",
    `/api/support-widget/${ID}/(?:session|messages|opening|about|flow|search|resolve|handoff|confirm|details|feedback|typing|rating)`,
  ],
  PUT: [
    `/api/schedule/${ID}`,
    "/api/lead-rules",
    "/api/lost-reasons",
    `/api/deals/${ID}/commission`,
    `/api/(?:templates|automation)/${ID}`,
  ],
  PATCH: [
    `/api/records/${ID}/${ID}`,
    `/api/(?:tasks|events|offers|matches)/${ID}`,
    `/api/deals/${ID}/checklist/${ID}`,
    "/api/today/arrangement",
    `/api/support/(?:tickets|macros)/${ID}`,
    `/api/support/tickets/${ID}/person`,
  ],
  DELETE: [
    `/api/records/${ID}/${ID}`,
    `/api/records/${ID}/views/${ID}`,
    `/api/(?:tasks|notes|offers|days-off|templates|automation)/${ID}`,
    `/api/support/macros/${ID}`,
  ],
};
const ALLOWED = Object.fromEntries(
  Object.entries(MAY).map(([method, paths]) => [method, new RegExp(`^(?:${paths.join("|")})$`)]),
);
/** Reading that starts something, leads to another service, or is only for programs. */
const NOT_READ =
  /^\/(?:mcp|setup|sign-up|connect-app|invitation|forgot-password|reset-password|\.well-known\/oauth[^/]*|api\/(?:v1|auth(?!\/get-session$)|connect|company-sign-in|setup|export|moves|hooks|apps(?!\/connections$)|calendars(?!$)|mailboxes(?!$)|feeds))(?:\/|$)/i;

/** Enough for a long note or message, too little to fill a disk with. */
export const MOST_BYTES = 32_000;
const CLOSED = "The demo does not do this. It works in an installation of your own.";

/** Pages that make no sense here lead to the start of the demo. */
const TO_START = /^\/(?:sign-in|sign-up|setup|forgot-password|reset-password|invitation|no-workspace)?(?:\/|$)$/i;

export type Refusal = { status: number; code: string; message: string; location?: string };
const refuse = (status: number, code: string, message: string): Refusal => ({ status, code, message });

/** Decides by method, address and size alone. Null: go on. */
export function refusalFor(method: string, url: string, length: string | undefined, chunked = false): Refusal | null {
  let path: string;
  try {
    // As the server reads it, so that neither a full address nor "/a/../setup" gets past the lists.
    path = decodeURIComponent(new URL(url.replace(/^[/\\]{2,}/, "/"), "http://demo.invalid").pathname).replace(/\/{2,}/g, "/");
  } catch {
    return refuse(400, "invalid", "This address cannot be read.");
  }
  if (method === "GET" || method === "HEAD") {
    if (TO_START.test(path)) return { ...refuse(307, "demo", CLOSED), location: "/demo" };
    return NOT_READ.test(path) ? refuse(403, "demo", CLOSED) : null;
  }
  if (method === "OPTIONS") return null;
  if (!ALLOWED[method]?.test(path)) return refuse(403, "demo", CLOSED);
  if (chunked || (length !== undefined && !/^\d+$/.test(length)))
    return refuse(411, "too_large", "The size of this request is missing.");
  if (Number(length ?? 0) > MOST_BYTES) return refuse(413, "too_large", "This is too long for the demo.");
  return null;
}

/** A home connection has a whole /64 of IPv6 addresses, so those count as one. */
export function limitKey(address: string | null): string {
  if (!address) return "direct";
  if (!isIPv6(address)) return address;
  const [head, tail = ""] = address.split("::");
  const left = head.split(":").filter(Boolean);
  const right = tail.split(":").filter(Boolean);
  const all = address.includes("::") ? [...left, ...Array(8 - left.length - right.length).fill("0"), ...right] : left;
  return `${all
    .slice(0, 4)
    .map((part) => part.replace(/^0+(?=.)/, ""))
    .join(":")}::/64`;
}

const EVERY = 30_000;
let measured = { at: 0, full: false };
/** True when the database has reached the size the operator set. Then nobody can write until older workspaces are gone. */
export async function demoFull(now = Date.now()): Promise<boolean> {
  if (now - measured.at < EVERY) return measured.full;
  const [{ size }] = await systemDb().$queryRaw<{ size: bigint }[]>`SELECT pg_database_size(current_database()) AS size`;
  measured = { at: now, full: Number(size) > settings().DEMO_DATABASE_MB * 1_000_000 };
  return measured.full;
}

/** All rules for one request, the limits per address included. */
export async function checkRequest(
  request: Pick<IncomingMessage, "method" | "url" | "headers">,
  limits = { reads: 3_000, images: 300, writes: 90, writesPerDay: 2_000 },
): Promise<Refusal | null> {
  const { method = "GET", url = "/", headers } = request;
  const reads = method === "GET" || method === "HEAD";
  // Only a plain path: "/_next/static/../../api/tasks" would otherwise walk past every rule below.
  if (reads && /^\/_next\/static\/[\w~./[\]()@-]+(?:\?[^#]*)?$/.test(url) && !url.includes("..")) return null;
  const refusal = refusalFor(method, url, headers["content-length"], headers["transfer-encoding"] !== undefined);
  if (refusal) return refusal;
  const forwarded = [headers["x-forwarded-for"] ?? []].flat().join(",");
  const caller = limitKey(plainAddress(forwarded.split(",").pop()));
  try {
    if (reads || method === "OPTIONS") {
      await limitUse(`demo:read:${caller}`, limits.reads, 60);
      // Each new size of a picture is worked out by the server, which costs far more than a page.
      if (url.includes("_next/image")) await limitUse(`demo:image:${caller}`, limits.images, 60);
      return null;
    }
    await limitUse(`demo:write:${caller}`, limits.writes, 60);
    await limitUse(`demo:day:${caller}`, limits.writesPerDay, 86_400);
    if (await demoFull()) return refuse(503, "demo_full", "The demo is full at the moment. Try again in a few hours.");
    return null;
  } catch (error) {
    if (error instanceof ApiError) return refuse(error.status, error.code, error.message);
    return refuse(503, "unavailable", "The demo cannot be reached at the moment. Try again in a minute.");
  }
}

function answer(request: IncomingMessage, response: ServerResponse, { status, code, message, location }: Refusal): void {
  const page = request.headers.accept?.includes("text/html") && !request.url?.startsWith("/api/");
  response.writeHead(status, {
    "content-type": page ? "text/html; charset=utf-8" : "application/json",
    ...{ "cache-control": "no-store", "x-content-type-options": "nosniff", connection: "close" },
    ...(location && { location }),
  });
  // The messages are fixed texts of this product, never something the visitor sent.
  const html = `<!doctype html><html lang="en"><meta name="viewport" content="width=device-width"><title>Demo</title><body style="font:16px/24px system-ui;margin:32px;max-width:480px"><p>${message}</p><p><a href="/demo">About this demo</a></p></body></html>`;
  response.end(page ? html : JSON.stringify({ error: { code, message } }));
}

/**
 * Puts the rules in front of the HTTP server of this process, so they hold for pages, server functions and every API
 * alike. Only in demo mode: a normal installation does not run any of this.
 */
export function guardServer(check: typeof checkRequest = checkRequest): () => void {
  const emit = http.Server.prototype.emit;
  http.Server.prototype.emit = function (this: http.Server, event: string | symbol, ...args: unknown[]) {
    if (event !== "request") return Reflect.apply(emit, this, [event, ...args]);
    const [request, response] = args as [IncomingMessage, ServerResponse];
    // Invented agencies do not belong in a search engine.
    response.setHeader("x-robots-tag", "noindex, nofollow");
    check(request)
      .then((refusal) => (refusal ? answer(request, response, refusal) : void Reflect.apply(emit, this, [event, ...args])))
      .catch(() => answer(request, response, refuse(503, "unavailable", "The demo cannot be reached at the moment.")));
    return true;
  };
  return () => {
    http.Server.prototype.emit = emit;
  };
}
