import assert from "node:assert/strict";
import { test } from "node:test";
import { systemDb } from "@/lib/db";
import { loadHelpSite } from "@/lib/support/help-site";
import { requireTenant } from "@/lib/support/tenant";
import * as websites from "@/lib/support/websites";
import { ensureWidget, getWidgetByKey } from "@/lib/support/widget";
import { makePerson, makeWorkspace, removeWorkspaces } from "@/tests/support/people";

const website = (id: number, over: Partial<websites.SupportWebsite> = {}): websites.SupportWebsite => ({
  id,
  name: `P${id}`,
  slug: `p${id}`,
  archived: false,
  url: null,
  ...over,
});
const refused = (code: string, work: () => Promise<unknown>) =>
  assert.rejects(work, (error: unknown) => error instanceof websites.WebsiteError && error.code === code);

test("the saved website is used while it is live, else the oldest live one", () => {
  const list = [website(1, { archived: true }), website(2), website(3)];
  assert.equal(websites.resolveWebsite(list, 3)?.id, 3);
  assert.equal(websites.resolveWebsite(list, null)?.id, 2, "nothing saved: oldest live");
  assert.equal(websites.resolveWebsite(list, 1)?.id, 2, "an archived choice falls back");
  assert.equal(websites.resolveWebsite(list, 99)?.id, 2, "a removed choice falls back");
  assert.equal(websites.resolveWebsite([website(1, { archived: true })], 1), null);
});

test("websites: names are unique in a workspace, and an archived one goes offline until it is restored", async () => {
  const workspace = await makeWorkspace("Sites");
  const other = await makeWorkspace("Sites elsewhere");
  const db = systemDb();
  try {
    const main = await websites.createWebsite(workspace, { name: "Main site" });
    const site = await websites.createWebsite(workspace, { name: "Marketing site", url: "https://example.com" });
    const row = await db.website.findUniqueOrThrow({ where: { id: site.id } });
    assert.deepEqual([row.slug, row.url], ["marketing-site", "https://example.com"]);

    await refused("name_taken", () => websites.createWebsite(workspace, { name: "marketing SITE" }));
    assert.equal(await db.website.count({ where: { workspaceId: workspace } }), 2, "a refused name creates nothing");
    const elsewhere = await websites.createWebsite(other, { name: "Marketing site" });
    assert.equal(
      (await db.website.findUniqueOrThrow({ where: { id: elsewhere.id } })).workspaceId,
      other,
      "names are unique per workspace only",
    );

    const rentals = await websites.createWebsite(workspace, { name: "Lettings" });
    await refused("name_taken", () => websites.renameWebsite(workspace, rentals.id, "Marketing Site"));
    await websites.renameWebsite(workspace, rentals.id, "Rentals");
    assert.equal((await db.website.findUniqueOrThrow({ where: { id: rentals.id } })).name, "Rentals");
    await refused("not_found", () => websites.setArchived(other, site.id, true));
    await refused("not_found", () => websites.renameWebsite(other, site.id, "Taken over"));

    const key = (await ensureWidget(requireTenant({ workspaceId: workspace, websiteId: site.id }))).key;
    const { slug } = await db.workspace.findUniqueOrThrow({ where: { id: workspace } });
    assert.equal((await getWidgetByKey(key))?.websiteId, site.id);
    assert.equal((await loadHelpSite(slug, "marketing-site"))?.tenant.websiteId, site.id);

    await websites.setArchived(workspace, site.id, true);
    assert.equal(await getWidgetByKey(key), null, "the embed code stops loading");
    assert.equal(await loadHelpSite(slug, "marketing-site"), null, "the help center goes offline");
    const listed = await websites.getWebsite(workspace);
    assert.deepEqual(
      listed.live.map((entry) => entry.id),
      [main.id, rentals.id],
    );
    assert.equal(listed.websites.find((entry) => entry.id === site.id)?.archived, true, "still listed, so it can be restored");

    await websites.setArchived(workspace, site.id, false);
    assert.equal((await getWidgetByKey(key))?.websiteId, site.id, "restoring brings the same key back");
  } finally {
    await removeWorkspaces(workspace, other);
  }
});

test("responsibility: only people with support access, replaced as a set, gone when the membership ends", async () => {
  const workspace = await makeWorkspace("Responsible");
  const db = systemDb();
  try {
    // One after the other: the overview lists websites oldest first.
    const site = await websites.createWebsite(workspace, { name: "Site" });
    const docs = await websites.createWebsite(workspace, { name: "Docs" });
    const ada = await makePerson(workspace, "REGULAR", { name: "ada", supportLevel: "agent" });
    const ben = await makePerson(workspace, "REGULAR", { name: "ben", supportLevel: "junior" });
    const seller = await makePerson(workspace, "REGULAR", { name: "seller" });

    assert.equal(
      await websites.setResponsible(workspace, site.id, [ada, seller]),
      false,
      "someone without support access is refused",
    );
    assert.equal(await db.supportWebsiteMember.count({ where: { websiteId: site.id } }), 0, "and nothing is saved");
    await refused("not_found", () => websites.setResponsible("another-workspace", site.id, [ada]));

    assert.equal(await websites.setResponsible(workspace, site.id, [ada, ben]), true);
    assert.equal(await websites.setResponsible(workspace, docs.id, [ada]), true);
    assert.deepEqual((await websites.responsibleWebsiteIds(workspace, ada)).sort(), [site.id, docs.id].sort());
    assert.equal(await websites.setResponsible(workspace, site.id, [ben]), true);
    const overview = await websites.loadWebsiteOverview(workspace);
    assert.deepEqual(
      overview.websites.map((entry) => [entry.name, entry.responsible.map((member) => member.name)]),
      [
        ["Site", ["ben"]],
        ["Docs", ["ada"]],
      ],
    );
    assert.deepEqual(overview.members.map((member) => member.name).sort(), ["ada", "ben"]);

    await websites.setArchived(workspace, docs.id, true);
    assert.deepEqual(
      await websites.responsibleWebsiteIds(workspace, ada),
      [],
      "an archived website does not narrow anyone's inbox",
    );
    await websites.setArchived(workspace, docs.id, false);

    await db.membership.deleteMany({ where: { workspaceId: workspace, userId: ben } });
    assert.equal(
      await db.supportWebsiteMember.count({ where: { userId: ben } }),
      0,
      "leaving the workspace ends the responsibility",
    );
    assert.deepEqual((await websites.loadWebsiteOverview(workspace)).websites[0].responsible, []);
  } finally {
    await removeWorkspaces(workspace);
  }
});
