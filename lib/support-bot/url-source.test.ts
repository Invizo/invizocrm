import { test } from "node:test";
import assert from "node:assert/strict";
import { fetchPageText, htmlToMarkdown, robotsDisallows } from "@/lib/support-bot/url-source";

const publicLookup = async () => [{ address: "93.184.216.34", family: 4 }];

function fakeFetch(routes: Record<string, { status?: number; type?: string; body: string }>) {
  return (async (input: URL | string) => {
    const path = new URL(String(input)).pathname;
    const route = routes[path];
    if (!route) return new Response("", { status: 404 });
    return new Response(route.body, { status: route.status ?? 200, headers: { "content-type": route.type ?? "text/html" } });
  }) as typeof fetch;
}

test("robots.txt: our group wins over *, longest rule wins, allow beats disallow on a tie", () => {
  assert.equal(robotsDisallows("User-agent: *\nDisallow: /private", "/private/a"), true);
  assert.equal(robotsDisallows("User-agent: *\nDisallow: /private", "/help"), false);
  assert.equal(robotsDisallows("User-agent: *\nDisallow: /\n\nUser-agent: InvizoBot\nAllow: /", "/help"), false);
  assert.equal(robotsDisallows("User-agent: *\nDisallow: /docs\nAllow: /docs/public", "/docs/public/x"), false);
  assert.equal(robotsDisallows("", "/x"), false);
});

test("a private address is refused before any request", async () => {
  let called = false;
  const fetchImpl = (async () => {
    called = true;
    return new Response("x");
  }) as typeof fetch;
  await assert.rejects(
    () => fetchPageText("https://internal.example/help", { fetchImpl, lookup: async () => [{ address: "10.0.0.5", family: 4 }] }),
    /private or internal/,
  );
  await assert.rejects(() => fetchPageText("https://169.254.169.254/latest", { fetchImpl }), /private or internal/);
  assert.equal(called, false);
});

test("robots disallow stops the read", async () => {
  const fetchImpl = fakeFetch({
    "/robots.txt": { type: "text/plain", body: "User-agent: *\nDisallow: /help" },
    "/help": { body: "<h1>Help</h1>" },
  });
  await assert.rejects(() => fetchPageText("https://homes.example/help", { fetchImpl, lookup: publicLookup }), /robots\.txt/);
});

test("a page that is down reports its status", async () => {
  const fetchImpl = fakeFetch({ "/help": { status: 503, body: "" } });
  await assert.rejects(() => fetchPageText("https://homes.example/help", { fetchImpl, lookup: publicLookup }), /HTTP 503/);
});

test("a redirect to a private address is refused", async () => {
  const fetchImpl = (async (input: URL | string) => {
    const url = new URL(String(input));
    if (url.pathname === "/robots.txt") return new Response("", { status: 404 });
    return new Response("", { status: 302, headers: { location: "https://127.0.0.1/admin" } });
  }) as typeof fetch;
  await assert.rejects(
    () => fetchPageText("https://homes.example/help", { fetchImpl, lookup: publicLookup }),
    /private or internal/,
  );
});

test("a successful read keeps headings and drops scripts and navigation", async () => {
  const html =
    "<html><head><title>Billing help</title></head><body><nav>Menu</nav><script>evil()</script><h1>Billing</h1><p>Charges happen monthly.</p><h2>Refunds</h2><ul><li>Within 14 days</li></ul></body></html>";
  const fetchImpl = fakeFetch({ "/robots.txt": { type: "text/plain", body: "" }, "/billing": { body: html } });
  const page = await fetchPageText("https://homes.example/billing", { fetchImpl, lookup: publicLookup });
  assert.equal(page.title, "Billing help");
  assert.match(page.markdown, /# Billing/);
  assert.match(page.markdown, /## Refunds/);
  assert.match(page.markdown, /- Within 14 days/);
  assert.ok(!/evil|Menu/.test(page.markdown));
});

test("an oversized page is refused", async () => {
  const fetchImpl = fakeFetch({ "/robots.txt": { body: "" }, "/big": { body: "a".repeat(1_100_000) } });
  await assert.rejects(() => fetchPageText("https://homes.example/big", { fetchImpl, lookup: publicLookup }), /larger than 1 MB/);
});

test("htmlToMarkdown decodes basic entities", () => {
  assert.equal(htmlToMarkdown("<p>Fish &amp; chips</p>").markdown, "Fish & chips");
});

test("robots.txt: * and $ work, and a hostile rule costs no time", () => {
  const blocked = (rule: string, path: string) => robotsDisallows(`User-agent: *\nDisallow: ${rule}`, path);
  assert.equal(blocked("/*.pdf$", "/files/a.pdf"), true);
  assert.equal(blocked("/*.pdf$", "/files/a.pdf?x=1"), false);
  assert.equal(blocked("/a*b*c", "/a-b-c-d"), true);
  assert.equal(blocked("/a*b*c", "/a-c-b"), false);
  assert.equal(blocked("/help$", "/help/a"), false);
  assert.equal(blocked("/a*a$", "/a"), false);
  const started = performance.now();
  assert.equal(blocked(`/${"*a".repeat(20_000)}b$`, `/${"a".repeat(400)}`), false);
  assert.ok(performance.now() - started < 500);
});

test("a page built to slow the reader down is read in one walk", () => {
  const megabyte = (piece: string) => piece.repeat(Math.ceil(1_000_000 / piece.length));
  for (const piece of ["<", "<a", "<nav>", "<!--", "<h1>", "<title>", "<script>", "<li", "</nav", "<nav></nav>", " \n", "&"]) {
    const started = performance.now();
    htmlToMarkdown(megabyte(piece));
    assert.ok(performance.now() - started < 2_000, `${piece} took ${Math.round(performance.now() - started)} ms`);
  }
});

test("headings may hold other tags, and odd signs in the text stay", () => {
  const { markdown } = htmlToMarkdown(
    "<style>a>b{}</style><h2 class='x'>\n <span>Open</span>\n hours</h2><p>Rent < 900 &amp; pets</p><!-- <h1>old</h1> --><nav>Menu</nav>Done",
  );
  assert.equal(markdown, "## Open hours\n\nRent < 900 & pets\n\nDone");
});
