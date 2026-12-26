import type { Page } from "@playwright/test";
import { looksRight, visit } from "./support/look";
import { expect, test } from "./support/world";

/** How the first link of the settings list sits in its box. */
const settingsLink = (page: Page) =>
  page
    .locator(".settings-rail .shell-nav-link")
    .first()
    .evaluate((link) => {
      const { justifyContent, paddingLeft, paddingRight, minHeight } = getComputedStyle(link);
      return { justifyContent, paddingLeft, paddingRight, minHeight };
    });

test("a collapsed menu leaves the list of the settings pages alone", async ({ world }) => {
  const boss = await world.signIn(await world.person("Ada Boss", "admin"), { viewport: { width: 1280, height: 800 } });
  await visit(boss, "/settings/support");
  const open = await settingsLink(boss);
  await boss.getByRole("button", { name: "Collapse menu" }).click();
  await expect(boss.getByRole("button", { name: "Expand menu" })).toBeVisible();
  expect(await settingsLink(boss)).toEqual(open);
  await expect(boss.locator(".shell-sidebar .shell-nav-link").first()).toHaveCSS("justify-content", "center");
  await looksRight(boss, "the settings with a collapsed menu");
  if (process.env.SHOTS) await boss.screenshot({ path: `${process.env.SHOTS}/menu-1280.png` });

  // The list is a row on a narrow window, where the menu is a drawer and the links are taller for a finger.
  await boss.setViewportSize({ width: 900, height: 800 });
  expect(await settingsLink(boss)).toEqual({ ...open, minHeight: "44px" });
  await looksRight(boss, "the settings list as a row");
});
