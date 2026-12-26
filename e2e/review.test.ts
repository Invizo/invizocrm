import { fillWorkspace } from "./support/filled";
import { fingerSized, looksRight, PHONE, visit } from "./support/look";
import { expect, test } from "./support/world";

test("the weekly review: judge a conversation, correct the source, on a phone and in the dark", async ({ world }) => {
  test.setTimeout(240_000);
  const { people } = await fillWorkspace(world);
  for (const colorScheme of ["light", "dark"] as const) {
    const page = await world.signIn(people.mona, { ...PHONE, colorScheme });
    await visit(page, "/support/review");
    await expect(page.getByRole("article")).toHaveCount(1);
    await looksRight(page, `review, ${colorScheme}`);
    await fingerSized(page, `review, ${colorScheme}`);
    if (process.env.SHOTS) await page.screenshot({ path: `${process.env.SHOTS}/review-${colorScheme}.png`, fullPage: true });
    await page.getByRole("button", { name: /Reviewed|Judged/ }).click();
    await looksRight(page, `judged, ${colorScheme}`);
    if (process.env.SHOTS) await page.screenshot({ path: `${process.env.SHOTS}/judged-${colorScheme}.png`, fullPage: true });
  }
});
