import AxeBuilder from "@axe-core/playwright";
import { expect, type Page } from "@playwright/test";

export const PHONE = { viewport: { width: 375, height: 760 }, hasTouch: true, isMobile: true };

/** No barrier that the automatic check knows (WCAG 2.2 A and AA), and nothing wider than the window. */
export async function looksRight(page: Page, what: string, options: { skip?: string } = {}) {
  await page.evaluate(() =>
    Promise.allSettled(
      document
        .getAnimations()
        .filter((move) => move.effect?.getComputedTiming().endTime !== Infinity)
        .map((move) => move.finished),
    ),
  );
  let check = new AxeBuilder({ page })
    .withTags(["wcag2a", "wcag2aa", "wcag21a", "wcag21aa", "wcag22aa"])
    .exclude("nextjs-portal");
  if (await page.locator('iframe[title="Support chat"]').count())
    check = check.exclude(['iframe[title="Support chat"]', "nextjs-portal"]);
  if (options.skip) check = check.exclude(options.skip);
  const { violations } = await check.analyze();
  const found = violations.flatMap((rule) =>
    rule.nodes
      .slice(0, 3)
      .map(
        (node) =>
          `${rule.id}: ${node.target.join(" ")} ${node.failureSummary?.split("\n")[1]?.trim() ?? ""} ${node.html.slice(0, 200)}`,
      ),
  );
  expect(found, `${what}: accessibility`).toEqual([]);
  const wider = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
  expect(wider, `${what}: wider than the window`).toBeLessThanOrEqual(0);
  const cut = await page.evaluate(() =>
    [...document.querySelectorAll<HTMLElement>("button, a, input, select, textarea")].flatMap((control) => {
      const box = control.getBoundingClientRect();
      if (box.width <= 1 || box.height <= 1 || !control.checkVisibility({ visibilityProperty: true })) return [];
      for (let around = control.parentElement; around && around !== document.body; around = around.parentElement) {
        const { overflowX, position } = getComputedStyle(around);
        if (overflowX === "auto" || overflowX === "scroll" || position === "fixed") return [];
        if (overflowX === "visible") continue;
        const edge = around.getBoundingClientRect();
        if (edge.width > 1 && (box.right > edge.right + 1 || box.left < edge.left - 1)) return [control.outerHTML.slice(0, 160)];
      }
      return [];
    }),
  );
  expect(cut, `${what}: controls cut off at the side`).toEqual([]);
}

/**
 * Every button, field and choice is at least 44px high and wide, the size a finger needs. Links in a text or a list are
 * left out, and so are the figures of the Results page, which stand in sentences and charts like links: the automatic check above already asks for room around them.
 */
export async function fingerSized(page: Page, what: string) {
  const small = await page.evaluate(() =>
    [
      ...document.querySelectorAll<HTMLElement>(
        "button, select, textarea, summary, input:not([type=hidden]), [role=button], [role=tab]",
      ),
    ].flatMap((control) => {
      if (control.closest("nextjs-portal, [aria-hidden=true], .r-fig, .r-week")) return [];
      if (!control.checkVisibility({ visibilityProperty: true })) return [];
      const ticked = control instanceof HTMLInputElement && (control.type === "checkbox" || control.type === "radio");
      const target = ticked ? (control.closest("label") ?? control.labels?.[0] ?? control) : control;
      const box = target.getBoundingClientRect();
      if (box.width <= 1 || box.height <= 1 || (box.width >= 43.5 && box.height >= 43.5)) return [];
      const name = control.getAttribute("aria-label") || control.textContent?.trim() || control.outerHTML;
      return [`${Math.round(box.width)}x${Math.round(box.height)} ${name.slice(0, 60)}`];
    }),
  );
  expect([...new Set(small)], `${what}: too small for a finger`).toEqual([]);
}

/** Opens a page of the CRM and waits until its streamed parts are in their place. */
export async function visit(page: Page, path: string) {
  await page.goto(path);
  await page.waitForFunction(
    () => document.readyState === "complete" && !document.querySelector('div[hidden][id^="S:"], template[id^="B:"]'),
  );
}

/**
 * Everything the page asks for has arrived: no placeholder bars and no "Loading" left, twice in a row. The wait is long
 * because a busy machine answers slowly; a page that never finishes still fails.
 */
export async function settled(page: Page) {
  const loading = () =>
    page.evaluate(() => {
      const root = document.querySelector("main") ?? document.body;
      if (root.querySelector('[aria-busy="true"], .ui-skeleton, [role="status"][aria-label="Loading"]')) return true;
      return [...root.querySelectorAll("*")].some((one) => !one.childElementCount && one.textContent?.trim() === "Loading");
    });
  await expect
    .poll(async () => (await loading()) || (await page.waitForTimeout(200), await loading()), { timeout: 60_000 })
    .toBe(false);
}

/** A small real picture. */
export const PICTURE = {
  name: "kitchen.png",
  mimeType: "image/png",
  buffer: Buffer.from(
    "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==",
    "base64",
  ),
};
