import { mkdirSync } from "node:fs";
import { fillWorkspace } from "./support/filled";
import { fingerSized, looksRight, PHONE, settled, visit } from "./support/look";
import { expect, test } from "./support/world";

const SHOTS = process.env.SHOTS;
if (SHOTS) mkdirSync(SHOTS, { recursive: true });

/** Screen, the buttons that lead to the dialog, and "menu" where the last one is an entry of a menu. */
const DIALOGS: [screen: string, ...buttons: string[]][] = [
  ["leads", "Add lead"],
  ["leads", "Columns"],
  ["leads", "More filters"],
  ["leads", "Save view"],
  ["lead", "Edit"],
  ["lead", "Convert to contact"],
  ["lead", "Change: Phone call"],
  ["lead", "Book event"],
  ["lead", "Log a call"],
  ["lead", "Plan a call"],
  ["contacts", "Add contact"],
  ["contact", "More actions", "Merge with another contact"],
  ["contact", "More actions", "Delete"],
  ["companies", "Add company"],
  ["properties", "Add property"],
  ["property", "Book viewing"],
  ["requests", "Add request"],
  ["deals", "Add deal"],
  ["deal", "Record an offer"],
  ["deal", "Counter-offer"],
  ["deal", "Accept"],
  ["deal", "Set commission"],
  ["deal", "Other stages", "Move to Lost"],
  ["calendar", "Book event"],
  ["tasks", "Add task"],
  ["conversation", "Send a property"],
  ["conversation", "Create lead"],
  ["conversation", "Find a person"],
  ["websites", "Add website"],
  ["support team", "Give support access"],
  ["support settings", "Add an AI service"],
  ["people", "Invite person"],
  ["teams", "Add team"],
  ["pipelines", "Add pipeline"],
  ["account", "Turn on"],
  ["workspace", "Remove example records"],
];

const sizes = { phone: PHONE, laptop: { viewport: { width: 1280, height: 900 } } };

for (const [size, options] of Object.entries(sizes))
  test(`every dialog holds up and closes with Escape: ${size}, in both themes`, async ({ world }) => {
    test.setTimeout(900_000);
    const { people, screens } = await fillWorkspace(world);
    const wrong: string[] = [];
    for (const theme of ["light", "dark"] as const) {
      const page = await world.signIn(people.dana, { ...options, colorScheme: theme });
      let shown = "";
      for (const [screen, ...buttons] of DIALOGS) {
        const what = `${buttons.at(-1)} on ${screen}, ${size}, ${theme}`;
        try {
          if (shown !== screen) {
            await visit(page, (screens as Record<string, string>)[screen] ?? "");
            await page.evaluate((value) => (document.documentElement.dataset.theme = value), theme);
            await settled(page);
            shown = screen;
          }
          // On a phone the person of a conversation stands in a panel over it.
          const details = page.getByRole("button", { name: "Show details" });
          if (buttons[0] === "Create lead" && (await details.isVisible())) await details.click();
          for (const name of buttons)
            await page
              .getByRole(name === buttons[0] ? "button" : "menuitem", { name, exact: true })
              .first()
              .click({ timeout: 8000 });
          const dialog = page.locator('[role="dialog"], [role="alertdialog"], dialog[open]').last();
          await expect(dialog, what).toBeVisible({ timeout: 8000 });
          await expect(dialog.locator('.ui-skeleton, [aria-busy="true"]'), what).toHaveCount(0, { timeout: 8000 });
          expect(await dialog.evaluate((box) => box.contains(document.activeElement)), `${what}: focus inside`).toBe(true);
          await looksRight(page, what);
          if (size === "phone") await fingerSized(page, what);
          if (SHOTS)
            await page.screenshot({
              path: `${SHOTS}/dialog-${size}-${theme}-${screen}-${buttons.at(-1)}.png`.replace(/ /g, "-"),
            });
          await page.keyboard.press("Escape");
          await expect(dialog, `${what}: closes`).toBeHidden({ timeout: 8000 });
        } catch (error) {
          wrong.push(`${what}: ${(error as Error).message}`.replace(/\s+/g, " ").slice(0, 600));
          shown = "";
        }
      }
      // The search over everything, and the menu a phone opens over the page.
      await visit(page, "/today");
      // The key only works once the page has taken over from the server's version.
      await expect(async () => {
        await page.keyboard.press("ControlOrMeta+K");
        await expect(page.getByRole("dialog")).toBeVisible({ timeout: 1000 });
      }).toPass({ timeout: 15_000 });
      await page.keyboard.type("Orchard");
      await expect(page.getByRole("option").first()).toBeVisible();
      await looksRight(page, `search, ${size}, ${theme}`).catch((error: Error) => wrong.push(error.message.slice(0, 600)));
      if (SHOTS) await page.screenshot({ path: `${SHOTS}/dialog-${size}-${theme}-search.png` });
      await page.keyboard.press("Escape");
      if (size === "phone") {
        await page.getByRole("button", { name: "Open menu" }).click();
        await expect(page.getByRole("link", { name: "Calendar", exact: true })).toBeVisible();
        await looksRight(page, `menu, ${theme}`).catch((error: Error) => wrong.push(error.message.slice(0, 600)));
        if (SHOTS) await page.screenshot({ path: `${SHOTS}/dialog-${size}-${theme}-menu.png` });
      }
      await page.context().close();
    }
    expect(wrong).toEqual([]);
  });
