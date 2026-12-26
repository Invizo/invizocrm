import assert from "node:assert/strict";
import { after, test } from "node:test";
import { closeDb, systemDb, workspaceDb } from "@/lib/db";
import { actOnOutgoing, collectFeed, listOutgoing, saveOutgoing } from "@/lib/listings/outgoing";
import { usualLayout } from "@/lib/listings/outgoing-shape";
import { closeQueue } from "@/lib/queue/jobs";
import { closeRateLimit } from "@/lib/security/rate-limit";
import { contextOf, makePerson, makeWorkspace, removeWorkspaces } from "@/tests/support/people";

after(async () => {
  await removeWorkspaces();
  await closeQueue();
  await closeRateLimit();
  await closeDb();
});

test("a feed holds published homes only, without a hidden address or private facts, and a replaced address is dead", async () => {
  const workspace = await makeWorkspace("Feeds out");
  const admin = await contextOf(await makePerson(workspace, "ADMIN"), workspace);
  const slug = () => `home-${Math.random().toString(36).slice(2, 12)}`;
  const home = (name: string, extra = {}) =>
    systemDb().property.create({
      data: {
        workspaceId: workspace,
        name,
        currency: "EUR",
        status: "ACTIVE",
        publicSlug: slug(),
        publishedAt: new Date(),
        ...extra,
      },
    });
  const shown = await home("12 Hidden Lane", {
    hideAddress: true,
    description: "Bright & <quiet> on Hidden Lane",
    tags: ["Owner is in a hurry"],
  });
  await home("Not public", { publishedAt: null });
  await home("Sold already", { status: "SOLD" });
  await saveOutgoing(admin, null, {
    name: "Portal",
    layout: usualLayout("xml"),
    chosen: { statuses: ["ACTIVE"], purposes: ["SALE", "RENT"], teamIds: [], sourced: false },
  });
  const [feed] = await listOutgoing(admin);
  const token = /feeds\/([\w-]+)\.xml$/.exec(feed.address)![1];
  const { body } = (await collectFeed(token))!;
  assert.ok(body.includes(shown.id));
  assert.equal(body.split("<listing>").length, 2);
  assert.ok(!/Hidden Lane|Not public|Sold already|hurry/.test(body), body);
  assert.ok(body.includes("Bright &amp; &lt;quiet&gt;"));

  await workspaceDb(workspace).property.update({ where: { id: shown.id }, data: { status: "SOLD" } });
  assert.ok(!(await collectFeed(token))!.body.includes(shown.id));

  await actOnOutgoing(admin, feed.id, { action: "new_address" });
  assert.equal(await collectFeed(token), null);
  await actOnOutgoing(admin, feed.id, { action: "pause" });
  const next = /feeds\/([\w-]+)\.xml$/.exec((await listOutgoing(admin))[0].address)![1];
  assert.equal(await collectFeed(next), null);
});
