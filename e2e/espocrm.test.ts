import { mkdirSync } from "node:fs";
import { workspaceDb } from "@/lib/db";
import { ESPO_KEY, fakeEspo } from "@/tests/support/espocrm";
import { looksRight, PHONE, visit } from "./support/look";
import { expect, test } from "./support/world";

const SHOTS = process.env.SHOTS;
if (SHOTS) mkdirSync(SHOTS, { recursive: true });

test("an admin connects EspoCRM, sees what may not be read, tries it out and brings everything over", async ({ world }) => {
  test.setTimeout(240_000);
  const old = await fakeEspo(3);
  try {
    const boss = await world.person("Ada Boss", "admin");
    const db = workspaceDb(world.workspaceId);
    const pipeline = await db.pipeline.create({
      data: {
        ...{ workspaceId: world.workspaceId, name: "Sales", position: 0, checklist: [] },
        stages: { create: [{ workspaceId: world.workspaceId, name: "Won", probability: 100, outcome: "WON", position: 0 }] },
      },
    });
    old.closed.add("Task");
    const page = await world.signIn(boss);
    await visit(page, "/settings/move");
    await page.getByLabel("Address of your EspoCRM").fill(old.address);
    await page.getByLabel("API key").fill("wrong-key");
    await page.getByRole("button", { name: "Connect and check" }).click();
    await expect(page.getByRole("alert").filter({ hasText: /key/i })).toBeVisible();
    await page.getByLabel("API key").fill(ESPO_KEY);
    await page.getByRole("button", { name: "Connect and check" }).click();
    await expect(page.getByText("The API user may not read: Tasks.")).toBeVisible();
    await looksRight(page, "EspoCRM connected");
    if (SHOTS) await page.screenshot({ path: `${SHOTS}/connected.png`, fullPage: true });
    old.closed.delete("Task");
    await page.getByRole("button", { name: "Check the rights again" }).click();
    await expect(page.getByText("The API user may not read: Tasks.")).toBeHidden();

    // "Prospecting" and "Closed Lost" have no place in this pipeline yet.
    await expect(page.getByText("2 stages have no place yet.")).toBeVisible();
    await page.getByLabel("Prospecting").selectOption({ label: `${pipeline.name}: Won` });
    await expect(page.getByText("1 stage has no place yet.")).toBeVisible();

    await page.getByRole("button", { name: "Run the trial" }).click();
    await expect(page.getByText("The trial is done. Nothing was saved.")).toBeVisible({ timeout: 60_000 });
    expect(await db.contact.count()).toBe(0);
    if (SHOTS) await page.screenshot({ path: `${SHOTS}/trial.png`, fullPage: true });

    await page.getByRole("button", { name: "Bring in", exact: true }).click();
    await expect(page.getByText("It cannot be undone in one step.")).toBeVisible();
    await page.getByRole("dialog").getByRole("button", { name: "Bring in" }).click();
    await expect(page.getByText("The import is done. No message was sent.")).toBeVisible({ timeout: 60_000 });
    expect(await db.contact.count()).toBeGreaterThan(3);
    await looksRight(page, "EspoCRM import done");
    if (SHOTS) await page.screenshot({ path: `${SHOTS}/done.png`, fullPage: true });

    for (const colorScheme of ["light", "dark"] as const) {
      const small = await world.signIn(boss, { ...PHONE, colorScheme });
      await visit(small, "/settings/move");
      await expect(small.getByText("The import is done. No message was sent.")).toBeVisible();
      await small.getByText(/^Fields of Contacts/).click();
      await looksRight(small, `EspoCRM on a phone, ${colorScheme}`);
      if (SHOTS) await small.screenshot({ path: `${SHOTS}/phone-${colorScheme}.png`, fullPage: true });
    }
  } finally {
    await old.close();
  }
});
