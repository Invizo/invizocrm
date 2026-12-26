import { mkdirSync } from "node:fs";
import { workspaceDb } from "@/lib/db";
import { fillWorkspace } from "./support/filled";
import { fingerSized, looksRight, PHONE, settled, visit } from "./support/look";
import { expect, test } from "./support/world";

const SHOTS = process.env.SHOTS;
if (SHOTS) mkdirSync(SHOTS, { recursive: true });

const sizes = {
  phone: PHONE,
  tablet: { viewport: { width: 768, height: 1024 }, hasTouch: true },
  laptop: { viewport: { width: 1280, height: 900 } },
  wide: { viewport: { width: 1920, height: 1080 } },
  // What a laptop shows at 200%: half the room, twice the pixels.
  zoomed: { viewport: { width: 640, height: 450 }, deviceScaleFactor: 2 },
};

for (const [size, options] of Object.entries(sizes))
  test(`every screen holds up: ${size}, in both themes`, async ({ world }) => {
    test.setTimeout(900_000);
    const { people, screens, open } = await fillWorkspace(world);
    const gone = await world.person("Gail Gone", null);
    const outside = await world.signIn(gone, options);
    await workspaceDb(world.workspaceId).membership.updateMany({
      where: { userId: gone.id },
      data: { deactivatedAt: new Date() },
    });
    const wrong: string[] = [];
    for (const theme of ["light", "dark"] as const) {
      const look = { ...options, colorScheme: theme };
      const boss = await world.signIn(people.dana, look);
      const agent = await world.signIn(people.sam, look);
      const visitor = await world.browser(look);
      const visits = [
        ...Object.entries(screens).map(([name, path]) => [name, path, boss] as const),
        ["agent, today", "/today", agent] as const,
        ["agent, no access to people", "/settings/people", agent] as const,
        ["agent, my account", "/settings/account", agent] as const,
        ...Object.entries(open).map(([name, path]) => [name, path, visitor] as const),
        ["no workspace", "/no-workspace", outside] as const,
      ];
      for (const [name, path, page] of visits) {
        await visit(page, path);
        await page.evaluate((value) => (document.documentElement.dataset.theme = value), theme);
        await settled(page);
        const what = `${name}, ${size}, ${theme}`;
        const note = (error: Error) => void wrong.push(error.message.replace(/\s+/g, " ").slice(0, 700));
        await looksRight(page, what).catch(note);
        if (size === "phone") await fingerSized(page, what).catch(note);
        const file = `${SHOTS}/${size}-${theme}-${name.replace(/\W+/g, "-")}.png`;
        if (SHOTS) await page.screenshot({ path: file, fullPage: true });
      }
      for (const page of [boss, agent, visitor]) await page.context().close();
    }
    expect(wrong).toEqual([]);
  });
