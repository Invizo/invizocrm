import assert from "node:assert/strict";
import { test } from "node:test";
import { helpSiteAlias } from "@/lib/support/help-site";
import { changeWebsiteSlug, takenSlugs, validateSlug } from "@/lib/support/website-slug";
import { createWebsite } from "@/lib/support/websites";
import { systemDb } from "@/lib/db";
import { makeWorkspace, removeWorkspaces } from "@/tests/support/people";

test("a slug is lower-cased and may not look like anything but a word", () => {
  assert.deepEqual(validateSlug(" City-Office "), { ok: true, slug: "city-office" });
  for (const bad of ["", "a", "-a1", "a1-", "a--b", "a b", "a/b", "x".repeat(41)]) assert.equal(validateSlug(bad).ok, false, bad);
});

test("changing a slug keeps the old one leading to the same website", async () => {
  const workspace = await makeWorkspace("Slugs");
  const other = await makeWorkspace("Slugs elsewhere");
  try {
    const city = await createWebsite(workspace, { name: "City" });
    const coast = await createWebsite(workspace, { name: "Coast" });
    const { slug } = await systemDb().workspace.findUniqueOrThrow({ where: { id: workspace } });

    assert.deepEqual(await changeWebsiteSlug(workspace, city.id, "downtown"), {
      ok: true,
      slug: "downtown",
      previous: "city",
      changed: true,
    });
    assert.equal(await helpSiteAlias(slug, "city"), "downtown");
    const status = async (websiteId: number, next: string, by = workspace) => {
      const result = await changeWebsiteSlug(by, websiteId, next);
      return result.ok ? 200 : result.status;
    };
    assert.equal(await status(coast.id, "downtown"), 409, "in use by another website");
    assert.equal(await status(coast.id, "city"), 409, "an old slug still leads somewhere else");
    assert.equal(await status(city.id, "no spaces"), 400);
    assert.equal(await status(city.id, "taken-over", other), 404, "another workspace cannot change it");
    assert.deepEqual([...(await takenSlugs(workspace))].sort(), ["city", "coast", "downtown"]);

    assert.equal(await status(city.id, "city"), 200, "a website may take its own old slug back");
    assert.equal(await helpSiteAlias(slug, "downtown"), "city");
  } finally {
    await removeWorkspaces(workspace, other);
  }
});
