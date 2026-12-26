import { lookup as dnsLookup } from "node:dns";
import http from "node:http";
import https from "node:https";
import { isIP } from "node:net";
import { assertNotDemo } from "@/lib/demo/closed";
import { originAllowed } from "@/lib/support/widget";

const TIMEOUT_MS = 5000;
const MAX_BYTES = 512 * 1024;
const MAX_REDIRECTS = 3;

/** Loopback, private, link-local, carrier NAT, multicast and reserved ranges: nothing this server should fetch for a user. */
export function isPrivateAddress(address: string): boolean {
  const kind = isIP(address);
  if (kind === 4) {
    const [a, b] = address.split(".").map(Number);
    return (
      a === 0 ||
      a === 10 ||
      a === 127 ||
      (a === 100 && b >= 64 && b <= 127) ||
      (a === 169 && b === 254) ||
      (a === 172 && b >= 16 && b <= 31) ||
      (a === 192 && b === 168) ||
      (a === 192 && b === 0) ||
      (a === 198 && (b === 18 || b === 19)) ||
      a >= 224
    );
  }
  if (kind === 6) {
    const lower = address.toLowerCase();
    const mapped = /^::ffff:(\d+\.\d+\.\d+\.\d+)$/.exec(lower);
    if (mapped) return isPrivateAddress(mapped[1]);
    // Anything outside global unicast 2000::/3 is loopback, unspecified, unique local, link-local or multicast.
    return !/^[23]/.test(lower) || lower.startsWith("2001:db8");
  }
  return true;
}

export type PageFetch = { status: number; location: string | null; body: string };
export type Fetcher = (url: URL) => Promise<PageFetch>;

/** One GET with no redirect following. The address is checked at connect time, so a DNS answer cannot change after the check. */
export const fetchPage: Fetcher = async (url) => {
  assertNotDemo();
  return new Promise((resolve, reject) => {
    const client = url.protocol === "https:" ? https : http;
    const req = client.request(
      url,
      {
        method: "GET",
        timeout: TIMEOUT_MS,
        headers: { "User-Agent": "InvizoSupport-InstallCheck/1.0", Accept: "text/html" },
        lookup: (hostname, options, callback) =>
          dnsLookup(hostname, options, (error, address, family) => {
            const list = Array.isArray(address) ? address : [{ address: address as string, family: family as number }];
            if (!error && list.some((entry) => isPrivateAddress(entry.address)))
              return callback(new Error("private_address"), "", 4);
            callback(error, address as never, family as never);
          }),
      },
      (res) => {
        const chunks: Buffer[] = [];
        let size = 0;
        res.on("data", (chunk: Buffer) => {
          size += chunk.length;
          chunks.push(chunk);
          // The script tag sits near the top or bottom; a huge page is cut off instead of read whole.
          if (size >= MAX_BYTES) res.destroy();
        });
        const done = () =>
          resolve({
            status: res.statusCode ?? 0,
            location: res.headers.location ?? null,
            body: Buffer.concat(chunks).toString("utf8").slice(0, MAX_BYTES),
          });
        res.on("end", done);
        res.on("close", done);
        res.on("error", reject);
      },
    );
    req.on("timeout", () => req.destroy(new Error("timeout")));
    req.on("error", reject);
    req.end();
  });
};

export type InstallCheck = {
  ok: boolean;
  host: string | null;
  script: boolean;
  keyMatch: boolean;
  hostAllowed: boolean;
  /** What the page source says about the user; the check does not run the page's scripts. */
  identity: string;
  /** Plain sentence naming what failed, or that all is well. */
  message: string;
  /** Set when the only problem is a missing domain, so the page can offer to add it. */
  addDomain: string | null;
};

const attr = (tag: string, name: string) => new RegExp(`${name}\\s*=\\s*["']([^"']*)["']`, "i").exec(tag)?.[1] ?? null;

/** Reads the widget script tag and any identify call out of page source. */
export function inspectHtml(html: string, expect: { key: string }) {
  const tags = html.match(/<script\b[^>]*support-widget\.js[^>]*>/gi) ?? [];
  const found = tags.map((tag) => attr(tag, "data-key"));
  const match = found.includes(expect.key);
  const call = /InvizoSupport\(\s*["']identify["']\s*,\s*\{([^}]{0,600})/.exec(html);
  const userId = call ? (/userId\s*:\s*["']([^"']{1,80})["']/.exec(call[1])?.[1] ?? null) : null;
  const identity = !call
    ? "No identify call on this page, so visitors are anonymous."
    : userId
      ? `An identify call was found for user ${userId}.`
      : "An identify call was found; the user is filled in when the page runs.";
  return { script: tags.length > 0, keyMatch: match, identity };
}

const fail = (message: string, partial: Partial<InstallCheck> = {}): InstallCheck => ({
  ok: false,
  host: null,
  script: false,
  keyMatch: false,
  hostAllowed: false,
  identity: "Not checked.",
  addDomain: null,
  ...partial,
  message,
});

/** Fetches the page from this server and reports script, key, domain and identity, saying which one failed. */
export async function checkInstallation(
  rawUrl: string,
  widget: { key: string; allowedDomains: string[] },
  fetcher: Fetcher = fetchPage,
): Promise<InstallCheck> {
  let url: URL;
  try {
    url = new URL(/^[a-z][a-z0-9+.-]*:\/\//i.test(rawUrl) ? rawUrl : `https://${rawUrl}`);
  } catch {
    return fail("That is not a valid page address.");
  }
  let page: PageFetch | null = null;
  try {
    for (let hop = 0; hop <= MAX_REDIRECTS; hop += 1) {
      if (url.protocol !== "http:" && url.protocol !== "https:") return fail("Only http and https pages can be checked.");
      if (url.username || url.password) return fail("Addresses with a username or password cannot be checked.");
      const host = url.hostname.replace(/^\[|\]$/g, "");
      if (
        host === "localhost" ||
        host.endsWith(".localhost") ||
        host.endsWith(".local") ||
        host.endsWith(".internal") ||
        (isIP(host) && isPrivateAddress(host))
      )
        return fail("Private and local addresses cannot be checked. Use the public address of the page.");
      const res = await fetcher(url);
      if (res.status >= 300 && res.status < 400 && res.location) {
        url = new URL(res.location, url);
        continue;
      }
      page = res;
      break;
    }
  } catch (error) {
    const reason = error instanceof Error ? error.message : "";
    if (reason === "private_address")
      return fail("Private and local addresses cannot be checked. Use the public address of the page.");
    return fail(reason === "timeout" ? "The page took longer than 5 seconds to answer." : "The page could not be reached.", {
      host: url.hostname,
    });
  }
  if (!page) return fail("The page redirected too many times.", { host: url.hostname });
  if (page.status >= 400) return fail(`The page answered with status ${page.status}.`, { host: url.hostname });

  const host = url.hostname.toLowerCase();
  const seen = inspectHtml(page.body, widget);
  const hostAllowed = originAllowed(url.origin, widget.allowedDomains);
  const base = { host, script: seen.script, keyMatch: seen.keyMatch, hostAllowed, identity: seen.identity, addDomain: null };
  if (!seen.script)
    return {
      ...base,
      ok: false,
      message: "The chat script was not found on this page. If it is added by JavaScript after load, this check cannot see it.",
    };
  if (!seen.keyMatch)
    return {
      ...base,
      ok: false,
      message: "The script is on the page but its key is not this website's key. Copy the snippet again.",
    };
  if (!hostAllowed)
    return {
      ...base,
      ok: false,
      addDomain: host,
      message: `The script and key are right, but ${host} is not under Allowed domains, so the chat will not appear.`,
    };
  return { ...base, ok: true, message: "The script was found, the key matches and the domain is allowed." };
}
