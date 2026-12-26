import "@/tests/support/demo-mode";
import assert from "node:assert/strict";
import http from "node:http";
import type { AddressInfo } from "node:net";
import { after, test } from "node:test";
import { z } from "zod";
import { closeDb, systemDb, workspaceDb } from "@/lib/db";
import { LIMIT_REACHED, pickedTime, scriptedCall, searchIn } from "@/lib/demo/assistant";
import { closeNetwork } from "@/lib/demo/closed";
import { checkDemoDatabase, removeEnded } from "@/lib/demo/database";
import { checkRequest, guardServer, limitKey, MOST_BYTES, refusalFor } from "@/lib/demo/gate";
import { startDemo } from "@/lib/demo/start";
import { checkSmtp } from "@/lib/mail/smtp";
import { closeQueue } from "@/lib/queue/jobs";
import { encrypt } from "@/lib/security/encrypt";
import { outsideFetch } from "@/lib/security/outside";
import { closeRateLimit } from "@/lib/security/rate-limit";
import { makeWorkspace, removeWorkspaces, stamp } from "@/tests/support/people";

const made: string[] = [];
const address = () => `demo-test-${stamp()}`;
const start = async (from = address(), now?: Date) => {
  const visitor = await startDemo(from, {}, now);
  made.push(visitor.workspaceId);
  return visitor;
};

after(async () => {
  await removeWorkspaces(...made);
  await systemDb().user.deleteMany({ where: { email: { endsWith: "@demo.invalid" }, memberships: { none: {} } } });
  await closeQueue();
  await closeRateLimit();
  await closeDb();
});

const post = (path: string, length = "2") => refusalFor("POST", path, length)?.status ?? null;

test("what could reach outside, bring files in or let somebody in is refused", () => {
  const closed = [
    ...["/api/auth/sign-up/email", "/api/auth/sign-in/email", "/api/files", "/api/integrations/ai", "/api/settings/email"],
    ...[
      "/api/hooks",
      "/api/mailboxes",
      "/api/calendars",
      "/api/members",
      "/api/moves",
      "/api/portals",
      "/mcp",
      "/today",
      "/demo",
    ],
    ...["/api/support-widget/key/attachments", "/api/v1/contacts", "/api/something-added-later"],
  ];
  for (const path of closed) assert.equal(post(path), 403, path);
  assert.equal(refusalFor("PUT", "/api/workspace", "2")?.status, 403);
  assert.equal(refusalFor("TRACE", "/", "0")?.status, 403);
});

test("the ways of the example itself are open", () => {
  for (const path of [
    "/api/auth/demo/start",
    "/api/tasks",
    "/api/records/contacts",
    "/api/support-widget/abc/messages",
    "/api/viewing",
  ])
    assert.equal(post(path), null, path);
  assert.equal(refusalFor("GET", "/today", undefined), null);
  assert.equal(refusalFor("GET", "/api/auth/get-session", undefined), null);
});

test("another way of writing a closed address does not open it", () => {
  for (const url of [
    "/api/export/x",
    "//api/export/x",
    "/api/%65xport/x",
    "/API/export/x",
    "/a/../api/export/x",
    "http://x/api/export/x",
    "/api\\export/x",
  ])
    assert.equal(refusalFor("GET", url, undefined)?.status, 403, url);
  assert.equal(post("/api/tasks/../hooks"), 403);
  assert.equal(refusalFor("GET", "/%E0%A4%A", undefined)?.status, 400);
  for (const url of ["/", "/sign-in?next=/x", "/sign-up", "/setup"])
    assert.equal(refusalFor("GET", url, undefined)?.location, "/demo", url);
});

test("a body without a size or over the limit is refused", () => {
  assert.equal(post("/api/tasks", String(MOST_BYTES)), null);
  assert.equal(post("/api/tasks", String(MOST_BYTES + 1)), 413);
  assert.equal(refusalFor("POST", "/api/tasks", undefined, true)?.status, 411);
});

test("one address is slowed down, and a whole IPv6 network counts as one", async () => {
  const headers = {
    "x-forwarded-for": `9.9.9.9, 2001:db8:${stamp()
      .slice(-4)
      .replace(/[^0-9]/g, "1")}::1`,
    "content-length": "2",
  };
  const ask = () =>
    checkRequest({ method: "POST", url: "/api/tasks", headers }, { reads: 5, images: 1, writes: 2, writesPerDay: 5 });
  await ask();
  await ask();
  assert.equal((await ask())?.status, 429);
  assert.equal(limitKey("2001:db8::1"), limitKey("2001:db8:0:0:ffff::2"));
  assert.notEqual(limitKey("2001:db8::1"), limitKey("2001:db8:0:1::1"));
});

test("the address of a static file is no way around the rules", async () => {
  const headers = { "x-forwarded-for": address() };
  const ask = (method: string, url: string) => checkRequest({ method, url, headers });
  assert.equal(await ask("GET", "/_next/static/chunks/app/(crm)/[id]/page-1a.js?dpl=1"), null);
  for (const way of ["/_next/static/../../api/hooks", "/_next/static/%2e%2e/%2e%2e/api/hooks", "/_next/static/..\\..\\api/hooks"])
    assert.ok(await ask("POST", way), way);
  const limits = { reads: 50, images: 1, writes: 2, writesPerDay: 5 };
  const picture = () => checkRequest({ method: "GET", url: "/_next/image?url=%2Fa.webp&w=640&q=75", headers }, limits);
  await picture();
  assert.equal((await picture())?.status, 429);
});

test("the rules stand in front of the server, and answers ask not to be indexed", async () => {
  const undo = guardServer((request) =>
    Promise.resolve(refusalFor(request.method!, request.url!, request.headers["content-length"])),
  );
  const server = http.createServer((_, response) => void response.end("inside"));
  try {
    await new Promise<void>((done) => server.listen(0, "127.0.0.1", done));
    const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
    const open = await fetch(`${base}/today`);
    assert.equal(await open.text(), "inside");
    assert.match(open.headers.get("x-robots-tag") ?? "", /noindex/);
    const shut = await fetch(`${base}/api/hooks`, { method: "POST", body: "{}" });
    assert.equal(shut.status, 403);
    assert.doesNotMatch(await shut.text(), /inside/);
  } finally {
    server.closeAllConnections();
    server.close();
    undo();
  }
});

test("nothing connects to a place outside, by whatever way", async () => {
  await assert.rejects(outsideFetch("https://example.com/"), /demo/i);
  await assert.rejects(checkSmtp({ url: "smtp://192.0.2.1" }));
  const undo = closeNetwork();
  try {
    // 192.0.2.1 is set aside for examples, so this reaches nobody even if the barrier fails.
    await assert.rejects(new Promise((done, fail) => http.get("http://192.0.2.1/", done).on("error", fail)), /does not connect/);
    assert.equal(await systemDb().workspace.count({ where: { id: "none" } }), 0, "its own database stays open");
  } finally {
    undo();
  }
});

test("no key or password can be stored", () => {
  assert.throws(() => encrypt("secret", "ai-provider"), /stores no keys/);
});

test("two visitors have a workspace each and see nothing of the other", async () => {
  const [one, two] = [await start(), await start()];
  assert.notEqual(one.workspaceId, two.workspaceId);
  const mine = await workspaceDb(one.workspaceId).property.findMany();
  assert.ok(mine.length >= 4);
  assert.ok(mine.every((home) => home.workspaceId === one.workspaceId));
  assert.equal(await workspaceDb(two.workspaceId).property.count({ where: { id: mine[0].id } }), 0);
  const members = await systemDb().membership.findMany({ where: { workspaceId: { in: [one.workspaceId, two.workspaceId] } } });
  assert.equal(new Set(members.map(({ userId }) => userId)).size, members.length, "nobody is in both");
});

test("one address starts three times a day", async () => {
  const from = address();
  for (let at = 0; at < 3; at++) await start(from);
  await assert.rejects(start(from), /Try again tomorrow/);
});

test("after a day the workspace and its people are gone, and nothing else", async () => {
  const real = await makeWorkspace("Real agency");
  made.push(real);
  const now = new Date();
  const [old, fresh] = [await start(address(), new Date(now.getTime() - 25 * 3_600_000)), await start()];
  await removeEnded(now);
  const left = await systemDb().workspace.findMany({ where: { id: { in: [real, old.workspaceId, fresh.workspaceId] } } });
  assert.deepEqual(left.map(({ id }) => id).sort(), [real, fresh.workspaceId].sort());
  assert.equal(await systemDb().user.count({ where: { id: old.userId } }), 0);
  assert.equal(await systemDb().user.count({ where: { id: fresh.userId } }), 1);
});

test("demo mode does not start beside real workspaces, nor a normal installation on a demo", async () => {
  made.push(await makeWorkspace("Real agency"));
  await start();
  await assert.rejects(checkDemoDatabase(true), /real workspaces/);
  await assert.rejects(checkDemoDatabase(false), /belongs to a demo/);
});

test("the script reads a wish and a time, and stops at its limit", async () => {
  assert.deepEqual(searchIn("a house with 3 bedrooms to buy under 500k"), {
    ...searchIn("a house with 3 bedrooms to buy under 500k"),
    priceMax: 500_000,
  });
  assert.equal(searchIn("hello there"), null);
  assert.equal(typeof pickedTime, "function");
  const schema = z.object({ kind: z.string(), answer: z.string() }).passthrough();
  const call = scriptedCall(`test-${stamp()}`, 1);
  const ask = () => call({ system: "", user: "", schema, jsonSchema: { name: "support_reply", schema: {} } } as never);
  assert.notEqual(((await ask()).data as { answer: string }).answer, LIMIT_REACHED);
  assert.equal(((await ask()).data as { answer: string }).answer, LIMIT_REACHED);
});

test("many visitors who start at the same moment all get their workspace", async () => {
  const visitors = await Promise.all(Array.from({ length: 25 }, () => start()));
  assert.equal(new Set(visitors.map((visitor) => visitor.workspaceId)).size, 25);
});
