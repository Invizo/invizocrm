import assert from "node:assert/strict";
import { after, before, test } from "node:test";
import { closeDb, systemDb } from "@/lib/db";
import { readListing } from "@/lib/properties/public";
import { closeQueue } from "@/lib/queue/jobs";
import { closeRateLimit } from "@/lib/security/rate-limit";
import { appAddress } from "@/lib/settings/address";
import { chooseListingWebsite, listingChatKey } from "@/lib/support/listing-chat";
import * as pub from "@/lib/support/public-chat";
import type { Tenant } from "@/lib/support/tenant";
import { ensureWidget, saveWidget } from "@/lib/support/widget";
import { makeWorkspace, removeWorkspaces, stamp } from "@/tests/support/people";
import { makeWebsite } from "@/tests/support/support";

const origin = "https://homes.example.com";
const own = new URL(appAddress()).origin;
const slugs = { quay: `house-leith-quay${stamp()}`, mill: `house-leith-mill${stamp()}`, sold: `house-leith-sold${stamp()}` };
const homes: Record<string, string> = {};
let workspaceId = "";
let tenant: Tenant;
let second: Tenant;
let key = "";

const page = (name: keyof typeof slugs) => `/homes/${slugs[name]}`;
const visitor = async (hostPath: string | null = null, widgetKey = key) =>
  pub.authenticatePublic(widgetKey, (await pub.openSession(widgetKey, { origin, hostPath })).token);
const ticketOf = (id: string) =>
  systemDb().supportTicket.findUniqueOrThrow({
    where: { id },
    select: { page: true, propertyId: true, messages: { where: { authorType: "NOTE" }, select: { body: true } } },
  });

before(async () => {
  workspaceId = await makeWorkspace("Listing chat", { currency: "GBP" });
  tenant = await makeWebsite(workspaceId, "Harbour Homes");
  second = await makeWebsite(workspaceId, "Lettings");
  key = (await ensureWidget(tenant)).key;
  for (const site of [tenant, second])
    await saveWidget(site, {
      ...{ allowedDomains: ["homes.example.com"], prechatFields: [], autoMessages: {}, quickReplies: [] },
      ...{ autoCloseDays: null, botFirst: false },
    });
  for (const [name, status] of [
    ["quay", "ACTIVE"],
    ["mill", "ACTIVE"],
    ["sold", "SOLD"],
  ] as const) {
    const row = await systemDb().property.create({
      data: {
        ...{ workspaceId, name: `${name} street 1`, city: "Leith", currency: "GBP", price: 450000, status },
        ...{ publicSlug: slugs[name], publishedAt: new Date(), hideAddress: name === "mill" },
      },
    });
    homes[name] = row.id;
  }
});
after(async () => {
  await removeWorkspaces(workspaceId);
  await Promise.all([closeQueue(), closeRateLimit(), closeDb()]);
});

test("a conversation started on a listing page carries that property and the page", async () => {
  const ctx = await visitor("/");
  const { ticketId } = await pub.publicSend(ctx, { message: "Is it still available?", path: `${page("quay")}?from=mail` });
  const ticket = await ticketOf(ticketId);
  assert.deepEqual([ticket.propertyId, ticket.page], [homes.quay, page("quay")]);

  // The chat that does not say where it is keeps the page it was opened on.
  const quiet = await visitor(page("mill"));
  const { ticketId: other } = await pub.publicSend(quiet, { message: "Hello" });
  assert.equal((await ticketOf(other)).propertyId, homes.mill);
});

test("the conversation follows the visitor to another home and says so to the team", async () => {
  const ctx = await visitor(page("quay"));
  const { ticketId } = await pub.publicSend(ctx, { message: "Is it still available?", path: page("quay") });
  await pub.publicSend(ctx, { message: "I also like your site", ticketId, path: "/about" });
  assert.deepEqual(await ticketOf(ticketId), { page: page("quay"), propertyId: homes.quay, messages: [] });
  await pub.publicSend(ctx, { message: "And this one?", ticketId, path: page("mill") });
  const moved = await ticketOf(ticketId);
  assert.equal(moved.propertyId, homes.mill);
  assert.deepEqual(moved.messages, [{ body: "The visitor is now on the page of mill street 1." }]);
  const { messages } = await pub.publicPoll(ctx, ticketId, null);
  assert.ok(!JSON.stringify(messages).includes("mill street 1"), "the visitor does not see the note or the hidden street");
});

test("the chat shows the home on the page, then the one the conversation is about, with public facts only", async () => {
  const ctx = await visitor();
  const { home } = await pub.publicAbout(ctx, { path: page("quay") });
  assert.equal(home?.name, "quay street 1");
  const { home: hidden } = await pub.publicAbout(ctx, { path: page("mill") });
  assert.ok(hidden && !JSON.stringify(hidden).includes("mill street"));
  assert.equal((await pub.publicAbout(ctx, { path: page("sold") })).home, null);
  assert.equal((await pub.publicAbout(ctx, { path: "/homes/not-a-home-at-all" })).home, null);

  const { ticketId } = await pub.publicSend(ctx, { message: "Hello", path: page("quay") });
  assert.equal((await pub.publicAbout(ctx, { path: "/about", ticketId })).home?.name, "quay street 1");
  assert.equal((await pub.publicAbout(ctx, { path: page("mill"), ticketId })).home?.name, hidden.name);
  const stranger = await visitor();
  assert.equal((await pub.publicAbout(stranger, { path: "/about", ticketId })).home, null);
});

test("property pages show the chosen website's chat, and nothing until one is chosen", async () => {
  assert.equal((await readListing(slugs.quay))?.chatKey, null);
  await assert.rejects(pub.openSession(key, { origin: own }), { code: "forbidden_origin" });

  await chooseListingWebsite(workspaceId, tenant.websiteId);
  assert.equal((await readListing(slugs.quay))?.chatKey, key);
  assert.ok((await pub.openSession(key, { origin: own, hostPath: page("quay") })).token);
  const other = (await ensureWidget(second)).key;
  await assert.rejects(pub.openSession(other, { origin: own }), { code: "forbidden_origin" });
  await assert.rejects(pub.openSession(key, { origin: "https://elsewhere.example" }), { code: "forbidden_origin" });

  await systemDb().website.update({ where: { id: tenant.websiteId }, data: { archivedAt: new Date() } });
  assert.equal(await listingChatKey(workspaceId), null);
  await assert.rejects(chooseListingWebsite(workspaceId, tenant.websiteId), { code: "not_found" });
  await systemDb().website.update({ where: { id: tenant.websiteId }, data: { archivedAt: null } });

  await chooseListingWebsite(workspaceId, null);
  assert.equal(await listingChatKey(workspaceId), null);
});

test("a website of another workspace cannot be chosen", async () => {
  const elsewhere = await makeWorkspace("Listing chat elsewhere", {});
  try {
    const theirs = await makeWebsite(elsewhere, "Theirs");
    await assert.rejects(chooseListingWebsite(workspaceId, theirs.websiteId), { code: "not_found" });
  } finally {
    await removeWorkspaces(elsewhere);
  }
});
