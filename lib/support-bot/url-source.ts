import { workspaceDb } from "@/lib/db";
import { publicFetch } from "@/lib/security/outside";
import { assertSafeOutboundUrl, OutboundUrlError, type LookupFn } from "@/lib/security/outbound-url";
import { replacePassages, SourceError } from "@/lib/support-bot/sources";
import { splitIntoPassages } from "@/lib/support-bot/passages";
import { tenantWhere, type Tenant } from "@/lib/support/tenant";

const AGENT = "InvizoBot";
export const MAX_PAGE_BYTES = 1_000_000;
const TIMEOUT_MS = 10_000;
const MAX_REDIRECTS = 3;

export type UrlDeps = { fetchImpl?: typeof fetch; lookup?: LookupFn };

export class UrlReadError extends Error {}

/** `*` stands for anything and a `$` at the end for the end. Not a regular expression: the rule comes from a stranger. */
function ruleMatches(rule: string, path: string): boolean {
  const whole = rule.endsWith("$");
  const [first, ...rest] = (whole ? rule.slice(0, -1) : rule).split("*");
  if (!path.startsWith(first)) return false;
  if (!rest.length) return !whole || path === first;
  let at = first.length;
  const last = whole ? (rest.pop() ?? "") : "";
  for (const part of rest) {
    const found = path.indexOf(part, at);
    if (found < 0) return false;
    at = found + part.length;
  }
  return path.length - last.length >= at && path.endsWith(last);
}

/** Disallow rules that apply to us: the matching agent group wins, else the `*` group. */
export function robotsDisallows(robots: string, path: string): boolean {
  const groups: { agents: string[]; rules: { allow: boolean; path: string }[] }[] = [];
  let current: (typeof groups)[number] | null = null;
  let lastWasAgent = false;
  for (const raw of robots.split(/\r?\n/)) {
    const line = raw.replace(/#.*/, "").trim();
    const m = /^([A-Za-z-]+)\s*:\s*(.*)$/.exec(line);
    if (!m) continue;
    const key = m[1].toLowerCase();
    if (key === "user-agent") {
      if (!current || !lastWasAgent) groups.push((current = { agents: [], rules: [] }));
      current.agents.push(m[2].toLowerCase());
      lastWasAgent = true;
    } else if ((key === "disallow" || key === "allow") && current) {
      lastWasAgent = false;
      if (m[2]) current.rules.push({ allow: key === "allow", path: m[2] });
    } else lastWasAgent = false;
  }
  const group = groups.find((g) => g.agents.includes(AGENT.toLowerCase())) ?? groups.find((g) => g.agents.includes("*"));
  if (!group) return false;
  // Longest matching rule wins; allow beats disallow on a tie.
  let best: { allow: boolean; length: number } | null = null;
  for (const rule of group.rules) {
    if (!ruleMatches(rule.path, path)) continue;
    if (!best || rule.path.length > best.length || (rule.path.length === best.length && rule.allow))
      best = { allow: rule.allow, length: rule.path.length };
  }
  return best ? !best.allow : false;
}

async function readBody(res: Response): Promise<string> {
  const reader = res.body?.getReader();
  if (!reader) return "";
  const chunks: Uint8Array[] = [];
  let total = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    total += value.byteLength;
    if (total > MAX_PAGE_BYTES) {
      await reader.cancel();
      throw new UrlReadError("The page is larger than 1 MB");
    }
    chunks.push(value);
  }
  return new TextDecoder("utf-8").decode(Buffer.concat(chunks));
}

/** One guarded GET: public addresses only, checked again on every redirect, with a time and size cap. */
async function guardedGet(raw: string, deps: UrlDeps): Promise<{ res: Response; url: URL }> {
  const doFetch = deps.fetchImpl ?? publicFetch;
  let target = raw;
  for (let hop = 0; hop <= MAX_REDIRECTS; hop++) {
    const { url } = await assertSafeOutboundUrl(target, { lookup: deps.lookup });
    const res = await doFetch(url, {
      redirect: "manual",
      headers: { "user-agent": `${AGENT}/1.0`, accept: "text/html,text/plain" },
      signal: AbortSignal.timeout(TIMEOUT_MS),
    });
    const location = res.status >= 300 && res.status < 400 ? res.headers.get("location") : null;
    if (!location) return { res, url };
    target = new URL(location, url).toString();
  }
  throw new UrlReadError("The page redirects too many times");
}

const ENTITIES: Record<string, string> = { amp: "&", lt: "<", gt: ">", quot: '"', "#39": "'", nbsp: " " };
const decode = (text: string) => text.replace(/&(amp|lt|gt|quot|nbsp|#39);/g, (_m, name: string) => ENTITIES[name]);
/** Parts of a page that hold no answer. */
const DROPPED = new Set(["script", "style", "noscript", "nav", "header", "footer", "aside", "svg", "form", "title"]);
const NEW_LINE = new Set(["p", "div", "tr", "ul", "ol", "table", "section", "article"]);

/** One walk from start to end, so that a page written to slow the reader down costs no more than any other. */
export function htmlToMarkdown(html: string): { title: string; markdown: string } {
  let out = "";
  let title = "";
  let heading: { level: number; text: string } | null = null;
  const neverClosed = new Set<string>();
  const write = (text: string) => {
    if (heading) heading.text += text;
    else out += text;
  };
  const endHeading = () => {
    const text = heading?.text.replace(/\s+/g, " ").trim();
    if (heading && text) out += `\n\n${"#".repeat(heading.level)} ${text}\n\n`;
    heading = null;
  };
  let at = 0;
  while (at < html.length) {
    const start = html.indexOf("<", at);
    if (start < 0) break;
    write(html.slice(at, start));
    at = start;
    if (html.startsWith("<!--", start)) {
      const end = html.indexOf("-->", start + 4);
      at = end < 0 ? html.length : end + 3;
      continue;
    }
    const [, slash, tag] = /^<(\/?)([a-z][a-z0-9]*|[!?])/i.exec(html.slice(start, start + 20)) ?? [];
    if (!tag) {
      write("<");
      at = start + 1;
      continue;
    }
    const end = html.indexOf(">", start);
    if (end < 0) break;
    at = end + 1;
    const name = tag.toLowerCase();
    if (!slash && DROPPED.has(name) && !neverClosed.has(name)) {
      const closing = new RegExp(`</${name}`, "gi");
      closing.lastIndex = at;
      const found = closing.exec(html);
      if (found) {
        if (name === "title") title ||= decode(html.slice(at, found.index)).replace(/\s+/g, " ").trim();
        const after = html.indexOf(">", found.index);
        at = after < 0 ? html.length : after + 1;
        write(" ");
      } else if (name === "script" || name === "style") at = html.length;
      else neverClosed.add(name);
    } else if (/^h[1-4]$/.test(name)) {
      endHeading();
      if (!slash) heading = { level: Number(name[1]), text: "" };
    } else if (name === "li" && !slash) {
      endHeading();
      write("\n- ");
    } else if (name === "br" || (slash && NEW_LINE.has(name))) write("\n\n");
    else if (name === "p") endHeading();
  }
  write(html.slice(at));
  endHeading();
  const markdown = decode(out)
    .replace(/[ \t]+/g, " ")
    .replace(/\n[ \t]+/g, "\n")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
  return { title, markdown };
}

export async function fetchPageText(raw: string, deps: UrlDeps = {}): Promise<{ title: string; markdown: string }> {
  const { url } = await assertSafeOutboundUrl(raw, { lookup: deps.lookup });
  const robots = await guardedGet(new URL("/robots.txt", url).toString(), deps)
    .then(async ({ res }) => (res.ok ? readBody(res) : ""))
    .catch((error) => {
      if (error instanceof OutboundUrlError) throw error;
      return "";
    });
  if (robots && robotsDisallows(robots, url.pathname + url.search))
    throw new UrlReadError("The site's robots.txt does not allow reading this page");
  const { res } = await guardedGet(url.toString(), deps);
  if (!res.ok) throw new UrlReadError(`The page answered HTTP ${res.status}`);
  const type = res.headers.get("content-type") ?? "";
  if (!/text\/(html|plain)/i.test(type)) throw new UrlReadError("The page is not HTML or plain text");
  const text = await readBody(res);
  const page = /text\/plain/i.test(type) ? { title: "", markdown: text.trim() } : htmlToMarkdown(text);
  if (!page.markdown) throw new UrlReadError("The page has no readable text");
  return page;
}

export async function createUrlSource(tenant: Tenant, input: { url: string; title?: string }, deps: UrlDeps = {}) {
  const db = workspaceDb(tenant.workspaceId);
  const { url } = await assertSafeOutboundUrl(input.url, { lookup: deps.lookup });
  const source = await db.botSource.create({
    data: { ...tenantWhere(tenant), kind: "URL", title: input.title?.trim() || url.hostname, url: url.toString() },
  });
  return source;
}

/** Re-reads one listed page. On failure the source is marked FAILED but its old passages stay answerable. */
export async function readUrlSource(tenant: Tenant, sourceId: string, deps: UrlDeps = {}) {
  const db = workspaceDb(tenant.workspaceId);
  const source = await db.botSource.findFirst({ where: { id: sourceId, ...tenantWhere(tenant), kind: "URL" } });
  if (!source?.url) throw new SourceError("not_found", "Source not found");
  try {
    const page = await fetchPageText(source.url, deps);
    await replacePassages(
      tenant,
      source.id,
      splitIntoPassages({ title: page.title || source.title, markdown: page.markdown, link: source.url }),
    );
    return { ok: true as const };
  } catch (error) {
    const message =
      error instanceof OutboundUrlError || error instanceof UrlReadError ? error.message : "The page could not be read";
    const kept = await db.botPassage.count({ where: { sourceId: source.id } });
    await db.botSource.update({
      where: { id: source.id },
      data: { status: kept ? "READY" : "FAILED", error: message, lastReadAt: new Date() },
    });
    return { ok: false as const, error: message };
  }
}
