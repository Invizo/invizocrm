import { workspaceDb } from "@/lib/db";
import { makeHome } from "@/tests/support/homes";
import { makeTeam } from "@/tests/support/people";
import { fakePortals } from "@/tests/support/portals";
import { looksRight, PHONE } from "./support/look";
import { expect, test } from "./support/world";

const SHOTS = process.env.SHOTS;

test("an administrator connects a portal, tests it, and a home says what it lacks", async ({ world }) => {
  test.setTimeout(100_000);
  const portals = await fakePortals();
  try {
    const db = workspaceDb(world.workspaceId);
    await db.workspace.update({ where: { id: world.workspaceId }, data: { country: "US" } });
    const boss = await world.person("Ada Boss", "admin");
    const team = await makeTeam(world.workspaceId, "Sales", [boss.id]);
    const home = await makeHome(world.workspaceId, "3 Ocean View", { teamIds: [team], assignedToId: boss.id });
    const page = await world.signIn(boss, { viewport: { width: 1280, height: 900 } });
    const { offered } = (await (await page.request.get("/api/portals")).json()) as { offered: unknown[] };
    test.skip(!offered.length, "A production build offers no made-up portals. Run this against the development server.");
    await page.goto("/settings/portals");
    await page.getByRole("button", { name: "Connect a portal" }).first().click();
    const dialog = page.getByRole("dialog");
    await dialog.getByLabel("Address of the interface").fill(portals.homes.address);
    await dialog.getByLabel("Branch number").fill(portals.homes.branch);
    await dialog.getByLabel(/key/i).fill(portals.homes.key);
    if (SHOTS) await page.screenshot({ path: `${SHOTS}/portal-dialog.png` });
    await dialog.getByRole("button", { name: "Connect", exact: true }).click();
    await expect(dialog).toBeHidden();
    await page.getByRole("button", { name: "Send a test listing" }).click();
    await expect(page.getByRole("link", { name: "3 Ocean View" })).toBeVisible();
    await looksRight(page, "portals");
    if (SHOTS) await page.screenshot({ path: `${SHOTS}/portals.png`, fullPage: true });
    await page.goto(`/properties/${home.id}`);
    await expect(page.getByText("The portal needs:")).toBeVisible();
    if (SHOTS) await page.screenshot({ path: `${SHOTS}/portal-card.png`, fullPage: true });
    await page
      .getByRole("button", { name: "Postcode" })
      .or(page.getByRole("button", { name: "Postal code" }))
      .click();
    await expect(page.getByLabel(/Postal code|Postcode/)).toBeFocused();
    const phone = await world.signIn(boss, PHONE);
    await phone.goto("/settings/portals");
    await expect(phone.getByRole("link", { name: "3 Ocean View" })).toBeVisible();
    await looksRight(phone, "portals, phone");
    if (SHOTS) await phone.screenshot({ path: `${SHOTS}/portals-phone.png`, fullPage: true });
  } finally {
    await portals.close();
  }
});
