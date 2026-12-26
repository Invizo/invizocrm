import { systemDb } from "@/lib/db";
import { VISITOR_LANGUAGES } from "@/lib/i18n/locales";
import { fillWorkspace } from "./support/filled";
import { fingerSized, looksRight, PHONE, visit } from "./support/look";
import { ALWAYS, expect, test } from "./support/world";

const shots = process.env.SHOTS;
/** German has the longest words, French the longest sentences, Bengali its own letters, Arabic runs from right to left. */
const LOOKED_AT = ["de", "fr", "bn", "ar"] as const;
const PAGES = [
  "appointment",
  "public home",
  "public help",
  "public help, no match",
  "public article",
  "public collection",
] as const;

test("every page for visitors holds on a phone in the languages that need the most room", async ({ world }) => {
  test.setTimeout(400_000);
  const { open } = await fillWorkspace(world);
  await systemDb().workspace.update({
    where: { id: world.tenant.workspaceId },
    data: { visitorLanguages: [...VISITOR_LANGUAGES] },
  });
  for (const colorScheme of ["light", "dark"] as const) {
    const page = await world.browser({ ...PHONE, colorScheme });
    for (const lang of LOOKED_AT)
      for (const name of PAGES) {
        const what = `${name} ${lang} ${colorScheme}`;
        await visit(page, `${open[name]}${open[name].includes("?") ? "&" : "?"}lang=${lang}`);
        await expect(page.locator(".visitor")).toHaveAttribute("dir", lang === "ar" ? "rtl" : "ltr");
        if (shots) await page.screenshot({ path: `${shots}/${what.replaceAll(/[ ,]+/g, "-")}.png`, fullPage: true });
        await looksRight(page, what);
        await fingerSized(page, what);
      }
  }
});

test("the browser's language counts until the visitor chooses one, and the choice stays on the way", async ({ world }) => {
  test.setTimeout(240_000);
  const { open } = await fillWorkspace(world);
  await systemDb().workspace.update({ where: { id: world.tenant.workspaceId }, data: { visitorLanguages: ["en", "de", "ar"] } });
  const page = await world.browser({ ...PHONE, locale: "de-DE" });
  await visit(page, open["public help"]);
  await expect(page.locator(".visitor")).toHaveAttribute("lang", "de");
  await page.locator(".visitor-langs summary").click();
  await page.getByRole("link", { name: "English" }).click();
  await expect(page.locator(".visitor")).toHaveAttribute("lang", "en");
  await page.locator(`a[href*="/articles/"]`).first().click();
  await expect(page).toHaveURL(/\/articles\/.*lang=en/);
  await expect(page.locator(".visitor")).toHaveAttribute("lang", "en");
  await visit(page, `${open["public help"]}?lang=fr`);
  await expect(page.locator(".visitor"), "a language the agency does not offer").toHaveAttribute("lang", "de");
});

test("the chat in Arabic runs from right to left", async ({ world }) => {
  test.setTimeout(240_000);
  await world.hours(ALWAYS);
  await systemDb().supportWidget.update({
    where: { websiteId: world.tenant.websiteId },
    data: { languages: ["en", "ar"] },
  });
  const site = await world.site();
  const page = await world.browser({ ...PHONE, locale: "ar-AE" });
  await page.goto(site.url);
  await page.locator("iframe").waitFor({ state: "attached" });
  await page.locator("button[aria-haspopup], button[aria-expanded]").last().click();
  const chat = { frame: page.frameLocator("iframe") };
  await expect(chat.frame.locator('[dir="rtl"]').first()).toBeVisible();
  if (shots) await page.screenshot({ path: `${shots}/chat-ar-home.png` });
  await looksRight(page, "chat in Arabic");
  await chat.frame.locator("textarea").first().fill("هل المنزل ما زال متاحاً؟ رقمي +971 50 123 4567");
  await page.keyboard.press("Enter");
  await page.waitForTimeout(3000);
  if (shots) await page.screenshot({ path: `${shots}/chat-ar.png` });
  await looksRight(page, "conversation in Arabic");
});
