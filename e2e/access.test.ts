import { globSync, readFileSync, writeFileSync } from "node:fs";
import type { Page } from "@playwright/test";
import { Prisma } from "@prisma/client";
import { systemDb, workspaceDb } from "@/lib/db";
import { encrypt } from "@/lib/security/encrypt";
import { makePerson, makeRole, makeWorkspace, removeWorkspaces } from "@/tests/support/people";
import { fillWorkspace } from "./support/filled";
import { expect, test, type World } from "./support/world";

/** Open to everybody on purpose. Each of these has its own check: a key in the address, a signature or a limit. */
const OPEN =
  /^\/api\/(auth|setup|health|viewing|appointment|sign-up|sign-out|invitation|help\/feedback|company-sign-in|homes|v1|feeds|hooks|connect|support-widget|valuation|mcp|password|two-step)(\/|$)/;
/** Ends the session of the test or goes on for ever. */
const SKIPPED = /^\/api\/(workspace\/switch|account\/sessions|sessions|support\/stream|support\/pulse)(\/|$)/;

type Address = { path: string; names: string[]; methods: string[] };
const addresses: Address[] = globSync("app/api/**/route.ts")
  .map((file) => {
    const path = file.replace(/^app/, "").replace(/\/route\.ts$/, "");
    const code = readFileSync(file, "utf8");
    return {
      path,
      names: [...path.matchAll(/\[(?:\.\.\.)?(\w+)\]/g)].map((match) => match[1]),
      methods: ["GET", "POST", "PUT", "PATCH", "DELETE"].filter((method) =>
        new RegExp(`export (?:const|async function|function) (?:\\{[^}]*\\b)?${method}\\b`).test(code),
      ),
    };
  })
  .filter(({ path }) => !OPEN.test(path) && !SKIPPED.test(path));

const call = async (page: Page, world: World, method: string, path: string) => {
  const address = new URL(path, world.address);
  address.searchParams.set("websiteId", String(world.websiteId));
  const answer = await page.request.fetch(address.href, {
    method,
    // The development server starts itself again when its memory runs full, and drops the open connections.
    maxRetries: 3,
    headers: { origin: new URL(world.address).origin },
    ...(method === "GET" ? {} : { data: { websiteId: world.websiteId } }),
    maxRedirects: 0,
    failOnStatusCode: false,
  });
  return { status: answer.status(), text: await answer.text().catch(() => "") };
};
const withIds = (path: string, id: string) =>
  path.replace("[type]", "contacts").replace(/\[(?:\.\.\.)?\w+\]/g, encodeURIComponent(id));

/** Every row of the workspace, table by table. What the work of the worker and the clock changes is left out. */
async function allRows(workspaceId: string): Promise<Record<string, string>> {
  const db = systemDb();
  const rows: Record<string, string> = {};
  for (const model of Prisma.dmmf.datamodel.models) {
    if (
      !model.fields.some((field) => field.name === "workspaceId") ||
      /^(SupportPresence|OutboxMessage|JobFailure)$/.test(model.name)
    )
      continue;
    const table = (db as unknown as Record<string, { findMany: (query: object) => Promise<object[]> }>)[
      model.name[0].toLowerCase() + model.name.slice(1)
    ];
    const found = await table.findMany({ where: { workspaceId } });
    rows[model.name] = found
      .map((row) => JSON.stringify(row, (_, value) => (typeof value === "bigint" ? String(value) : value)))
      .sort()
      .join("\n");
  }
  return rows;
}

test("no address answers without a session", async ({ world }) => {
  test.setTimeout(600_000);
  const nobody = await world.browser();
  const wrong: string[] = [];
  const unread: string[] = [];
  for (const { path, methods } of addresses)
    for (const method of methods) {
      const { status } = await call(nobody, world, method, withIds(path, "1"));
      // 400: the body was refused before anybody was asked who they are. Nothing happened and nothing is told.
      if (![400, 401, 403].includes(status)) wrong.push(`${method} ${path}: ${status}`);
      if (status === 400) unread.push(`${method} ${path}`);
    }
  console.log(`${addresses.length} addresses, refused for their body only: ${unread.join(", ")}`);
  expect(addresses.length).toBeGreaterThan(150);
  expect(wrong).toEqual([]);
});

test("an admin of another workspace reads and changes nothing here", async ({ world }) => {
  test.setTimeout(1_500_000);
  await fillWorkspace(world);
  // The worker chooses conversations to review every hour. This workspace had its turn, so nothing changes by itself.
  await systemDb().supportWorkspaceSettings.updateMany({
    where: { workspaceId: world.workspaceId },
    data: { reviewPickedAt: new Date() },
  });
  const elsewhere = await makeWorkspace("Elsewhere");
  const wrong: string[] = [];
  try {
    const email = `eve-${Date.now()}@example.com`;
    const eve = await makePerson(elsewhere, "ADMIN", { name: "Eve Elsewhere", email, password: true });
    const page = await world.signIn({ id: eve, name: "Eve Elsewhere", email });
    const before = await allRows(world.workspaceId);
    const ids = Object.entries(before)
      .filter(([, text]) => text)
      .map(([model, text]) => {
        const row = JSON.parse(text.split("\n")[0]) as Record<string, unknown>;
        return [model, String(row.id ?? row.userId ?? "")] as const;
      })
      .filter(([, id]) => id);
    const names = ["Harbour Street", "Priya Raman", "Tomas Weber"];
    for (const { path, names: parts, methods } of addresses)
      for (const method of methods)
        for (const [model, id] of parts.some((name) => name !== "type") ? ids : [["none", "1"] as const]) {
          const { status, text } = await call(page, world, method, withIds(path, id));
          const seen = names.filter((name) => text.includes(name));
          if (seen.length) wrong.push(`${method} ${path} with ${model}: ${status}, shows ${seen.join(", ")}`);
          if (status >= 500) wrong.push(`${method} ${path} with ${model}: ${status}`);
          if (status < 300 && parts.some((name) => /id$/i.test(name)))
            wrong.push(`${method} ${path} with ${model}: ${status} ${text.slice(0, 80)}`);
        }
    const after = await allRows(world.workspaceId);
    for (const [model, text] of Object.entries(before)) if (text !== after[model]) wrong.push(`${model} changed`);
  } finally {
    await removeWorkspaces(elsewhere);
  }
  expect(wrong).toEqual([]);
});

/** What only somebody with rights over the settings may ask for. */
const SETTINGS =
  /^\/api\/(access|apps|automation|channels|developers|enquiries|export|installation|intake|jobs|lead-rules|listings|lost-reasons|mail-service|moves|outbox|people|pipelines|retention|roles|sign-in-rules|sign-ins|teams|workspace)(\/|$)/;

/** Open to every colleague: names for choosing an agent, the reasons for a lost deal, their own AI apps. */
const FOR_EVERYBODY = ["GET /api/people", "GET /api/pipelines", "GET /api/apps/connections"];

test("an agent without rights over the settings gets into none of them", async ({ world }) => {
  test.setTimeout(600_000);
  const roleId = await makeRole(world.workspaceId, "Agent");
  const page = await world.signIn(await world.person("Ann Agent", "agent", { roleIds: [roleId] }));
  const open: string[] = [];
  const all: string[] = [];
  for (const { path, methods } of addresses)
    for (const method of methods) {
      const { status, text } = await call(page, world, method, withIds(path, "1"));
      all.push(`${status} ${method} ${path} ${text.slice(0, 90)}`);
      if (status < 300 && SETTINGS.test(path) && !FOR_EVERYBODY.includes(`${method} ${path}`))
        open.push(`${method} ${path}: ${text.slice(0, 120)}`);
    }
  if (process.env.LIST) writeFileSync(process.env.LIST, all.join("\n"));
  expect(open).toEqual([]);
});

test("no address hands a stored key or password to an admin's browser", async ({ world }) => {
  test.setTimeout(900_000);
  await fillWorkspace(world);
  const db = workspaceDb(world.workspaceId);
  const { workspaceId } = world;
  const mark = (name: string, purpose: string) => encrypt(`marker-of-${name}`, purpose);
  await db.mailService.create({
    data: {
      ...{ workspaceId, kind: "resend", fromName: "Agency", fromEmail: "a@example.com", hookToken: `mark-${workspaceId}` },
      ...{ secret: mark("mail", "mail-service"), hookSecret: mark("mail-hook", "mail-service") },
    },
  });
  await db.channelAccount.create({
    data: {
      ...{ workspaceId, apiKey: mark("channel", "channel-account"), keyHint: "mark", publicKey: "none" },
      hookToken: `mark-${workspaceId}`,
    },
  });
  await db.aiProvider.updateMany({ data: { keyEncrypted: mark("ai", "ai-provider") } });
  const source = await db.listingSource.create({ data: { workspaceId, name: "Marked", kind: "url", format: "csv" } });
  await db.listingSource.update({ where: { id: source.id }, data: { secret: mark("source", `listings:${source.id}`) } });
  const portal = await db.portalConnection.create({ data: { workspaceId, name: "Marked", hookToken: `mark-${workspaceId}` } });
  await db.portalConnection.update({ where: { id: portal.id }, data: { pullSecret: mark("portal", `portal:${portal.id}`) } });
  const page = await world.signIn(await world.person("Ada Admin", "admin"));
  const ids = Object.values(await allRows(world.workspaceId))
    .filter(Boolean)
    .map((text) => (JSON.parse(text.split("\n")[0]) as { id?: string }).id)
    .filter((id): id is string => Boolean(id));
  const wrong = new Set<string>();
  for (const { path, names: parts, methods } of addresses.filter((entry) => entry.methods.includes("GET")))
    for (const id of parts.some((name) => name !== "type") ? ids : ["1"]) {
      const { status, text } = await call(
        page,
        world,
        methods.find((method) => method === "GET")!,
        withIds(path, id),
      );
      if (status >= 300) continue;
      const found = /marker-of-[\w-]+|"v1\.[\w-]{38,}|"\w*(encrypted|passwordHash)":\s*"/i.exec(text);
      if (found) wrong.add(`${path}: ${found[0].slice(0, 40)}`);
    }
  expect([...wrong]).toEqual([]);
});
