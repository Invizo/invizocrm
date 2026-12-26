/**
 * Guard for addresses the server calls because a team member typed them in: HTTPS only, no credentials, and every
 * resolved address must be public. It runs when an address is saved and again before each use. The connection itself
 * goes through `publicFetch`, which checks the address it really connects to.
 */
import { promises as dns } from "node:dns";
import net from "node:net";
import { assertNotDemo } from "@/lib/demo/closed";
import { isPublicAddress } from "@/lib/security/addresses";

export type LookupFn = (hostname: string) => Promise<Array<{ address: string; family: number }>>;

export type OutboundUrlErrorCode =
  "invalid_url" | "not_https" | "credentials" | "blocked_host" | "blocked_address" | "unresolvable";

export class OutboundUrlError extends Error {
  constructor(
    readonly code: OutboundUrlErrorCode,
    message: string,
  ) {
    super(message);
  }
}

const defaultLookup: LookupFn = (hostname) => {
  assertNotDemo();
  return dns.lookup(hostname, { all: true, verbatim: true });
};

export const isBlockedAddress = (ip: string) => !isPublicAddress(ip);

function isBlockedHostname(host: string) {
  const h = host.toLowerCase().replace(/\.$/, "");
  return (
    h === "localhost" ||
    h.endsWith(".localhost") ||
    h.endsWith(".internal") ||
    h.endsWith(".local") ||
    h === "metadata" ||
    (!h.includes(".") && net.isIP(h) === 0)
  );
}

/** Throws `OutboundUrlError` unless the URL is HTTPS without credentials and resolves only to public addresses. */
export async function assertSafeOutboundUrl(raw: string, options: { lookup?: LookupFn } = {}) {
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    throw new OutboundUrlError("invalid_url", "Enter a valid URL.");
  }
  if (url.protocol !== "https:") throw new OutboundUrlError("not_https", "The URL must start with https://.");
  if (url.username || url.password) throw new OutboundUrlError("credentials", "The URL must not contain a username or password.");
  const host = url.hostname.replace(/^\[|\]$/g, "");
  if (net.isIP(host)) {
    if (isBlockedAddress(host)) throw new OutboundUrlError("blocked_address", "The URL points to a private or internal address.");
    return { url, addresses: [host] };
  }
  if (isBlockedHostname(host)) throw new OutboundUrlError("blocked_host", "The URL points to an internal host name.");
  let records: Array<{ address: string }>;
  try {
    records = await (options.lookup ?? defaultLookup)(host);
  } catch {
    throw new OutboundUrlError("unresolvable", `The host ${host} could not be resolved.`);
  }
  if (records.length === 0) throw new OutboundUrlError("unresolvable", `The host ${host} could not be resolved.`);
  const blocked = records.find((r) => isBlockedAddress(r.address));
  if (blocked) throw new OutboundUrlError("blocked_address", "The URL resolves to a private or internal address.");
  return { url, addresses: records.map((r) => r.address) };
}

export function isSlackWebhookUrl(raw: string) {
  return /^https:\/\/hooks\.slack\.com\/services\/[A-Za-z0-9_/-]+$/.test(raw.trim());
}

/** `https://hooks.slack.com/services/T0…/B0…/xyz` → `hooks.slack.com/…/xyz`-style hint without the secret path. */
export function maskUrl(raw: string) {
  try {
    const url = new URL(raw);
    return `${url.hostname}/…`;
  } catch {
    return "…";
  }
}
