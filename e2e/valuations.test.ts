import { mkdirSync } from "node:fs";
import { workspaceDb } from "@/lib/db";
import { createFlow, publishFlow, saveFlow } from "@/lib/support-flows/store";
import { makeHome, openAllWeek } from "@/tests/support/homes";
import { contextOf, makeRole } from "@/tests/support/people";
import { fingerSized, looksRight, PHONE, settled, visit } from "./support/look";
import { ALWAYS, chatOn, expect, test } from "./support/world";

const SHOTS = process.env.SHOTS;
if (SHOTS) mkdirSync(SHOTS, { recursive: true });

test("an admin chooses who values homes, an owner books a visit in a flow on a phone, and the valuer prepares it", async ({
  world,
}) => {
  test.setTimeout(240_000);
  await world.hours(ALWAYS);
  const db = workspaceDb(world.workspaceId);
  await db.workspace.update({ where: { id: world.workspaceId }, data: { country: "GB", currency: "GBP", timeZone: "UTC" } });
  const role = await makeRole(world.workspaceId, "Agent");
  const boss = await world.person("Ada Boss", "admin");
  const nora = await world.person("Nora North", "agent", { roleIds: [role] });
  const sam = await world.person("Sam Seller", "agent", { roleIds: [role] });
  await openAllWeek(await contextOf(boss.id, world.workspaceId), nora.id);

  // What the agency did at the address before: Sam sold it.
  const sold = await makeHome(world.workspaceId, "12 Elm Road", {
    ...{ assignedToId: sam.id, currency: "GBP", city: "Northbridge", postalCode: "NB1 4AA", status: "SOLD" },
    ...{ closedOn: new Date("2025-03-14"), publicSlug: null, publishedAt: null },
  });
  const pipeline = await db.pipeline.create({
    data: {
      ...{ workspaceId: world.workspaceId, name: "Sales", position: 0, checklist: [] },
      stages: { create: [{ workspaceId: world.workspaceId, name: "Won", probability: 100, outcome: "WON", position: 0 }] },
    },
    include: { stages: true },
  });
  await db.deal.create({
    data: {
      ...{ workspaceId: world.workspaceId, name: "Sale of 12 Elm Road", assignedToId: sam.id, propertyId: sold.id },
      ...{ stageId: pipeline.stages[0].id, currency: "GBP", finalPrice: 310_000, closedOn: new Date("2025-03-14") },
    },
  });

  // Settings: nobody yet, then Nora for Northbridge.
  const admin = await world.signIn(boss);
  await visit(admin, "/settings/leads");
  const card = admin.locator("form", { has: admin.getByRole("heading", { name: "Valuation visits" }) });
  await expect(card.getByText("Nobody is chosen, so the chat does not offer valuation visits.")).toBeVisible();
  await card.getByLabel("Nora North").check();
  const hers = card.getByRole("group", { name: "Nora North" });
  await hers.getByLabel("Areas").fill("Northbridge, NB2");
  await looksRight(admin, "valuation visits in settings");
  if (SHOTS) await admin.screenshot({ path: `${SHOTS}/valuers-laptop.png`, fullPage: true });
  await card.getByRole("button", { name: "Save" }).click();
  await expect(admin.getByText("Valuation visits saved")).toBeVisible();
  await visit(admin, "/settings/leads");
  await expect(card.getByRole("group", { name: "Nora North" }).getByLabel("Areas")).toHaveValue("northbridge, nb2");
  for (const theme of ["light", "dark"] as const) {
    const small = await world.signIn(boss, { ...PHONE, colorScheme: theme });
    await visit(small, "/settings/leads");
    await small.evaluate((value) => (document.documentElement.dataset.theme = value), theme);
    await settled(small);
    await looksRight(small, `valuation visits in settings on a phone, ${theme}`);
    await fingerSized(small, `valuation visits in settings on a phone, ${theme}`);
    if (SHOTS) await small.screenshot({ path: `${SHOTS}/valuers-phone-${theme}.png`, fullPage: true });
    await visit(small, "/settings/hours");
    await expect(small.getByLabel("Length of a valuation visit").first()).toBeVisible();
    await looksRight(small, `hours with the valuation length on a phone, ${theme}`);
    if (SHOTS) await small.screenshot({ path: `${SHOTS}/hours-phone-${theme}.png`, fullPage: true });
    await small.context().close();
  }

  // The editor offers the step and tries it out without booking.
  await visit(admin, `/support/websites/${world.websiteId}/bot`);
  await admin.getByRole("tab", { name: /^Flows/ }).click();
  await admin.getByLabel("Name of the new flow").fill("Owners");
  await admin.getByRole("button", { name: "Create flow" }).click();
  const step = (n: number) => admin.locator(".support-flow-step").nth(n - 1);
  await step(1).getByLabel("Message").fill("Thinking of selling or letting?");
  await admin.getByLabel("Add a step after the last step").selectOption({ label: "Offer a valuation visit" });
  await step(2).getByLabel("Message").fill("We visit you and look at your home.");
  await expect(step(2).getByText(/It needs someone marked for valuation visits/)).toBeVisible();
  await admin.getByLabel("Add a step after the last step").selectOption({ label: "Finish" });
  await admin.getByRole("button", { name: "Try the draft" }).click();
  await admin.getByRole("button", { name: "Book a valuation visit" }).click();
  await expect(admin.getByLabel("Preview conversation").getByText("The valuation visit is booked.")).toBeVisible();
  await looksRight(admin, "the flow editor with a valuation step");
  expect(await db.event.count()).toBe(0);

  // The flow: one step books the visit.
  const { id } = await createFlow(world.tenant, "Selling");
  const steps = [
    { id: "value", type: "valuation", text: "We visit you and tell you what your home could bring." },
    { id: "bye", type: "message", text: "See you then." },
    { id: "over", type: "end" },
  ];
  await saveFlow(world.tenant, id, { draft: { trigger: { type: "new" }, steps } as never });
  await publishFlow(world.tenant, id);

  const site = await world.site();
  const page = await world.browser(PHONE);
  await page.goto(site.url);
  const { frame, open, say } = chatOn(page);
  await open();
  await expect(frame.getByText("What is the address of the home? The street and number are enough for now.")).toBeVisible();
  await say("12 Elm Road");
  await expect(frame.getByText("Which postal code and town is it in?")).toBeVisible();
  await say("NB1 4AA Northbridge");
  await expect(frame.getByText("These times are free for a valuation visit at 12 Elm Road, NB1 4AA Northbridge.")).toBeVisible();
  const times = frame.getByRole("group", { name: "Free times" });
  await expect(times.getByRole("button").first()).toBeInViewport();
  await looksRight(page, "valuation times offered by a flow");
  await times.getByRole("button", { name: /9:00/ }).first().click();
  await expect(frame.getByText("What name should the visit be under?")).toBeVisible();
  await say("Vera Owner");
  await say("vera.owner@example.com");
  await expect(
    frame.getByText(/Shall I book a valuation visit at 12 Elm Road.*Vera Owner.*vera\.owner@example\.com/s),
  ).toBeVisible();
  expect(await db.event.count()).toBe(0);
  await looksRight(page, "a flow asking for a yes to a valuation");
  if (SHOTS) await page.screenshot({ path: `${SHOTS}/flow-yes-phone.png` });
  await frame.getByRole("button", { name: "Yes, go ahead" }).click();
  await expect(frame.getByText(/Your valuation visit at 12 Elm Road, NB1 4AA Northbridge is booked for/)).toBeVisible();
  await expect(frame.getByText("See you then.")).toBeVisible();
  const event = await db.event.findFirstOrThrow({ where: { type: "VALUATION" } });
  expect([event.source, event.agentIds, event.place]).toEqual(["chatbot", [nora.id], "12 Elm Road, NB1 4AA Northbridge"]);

  // The valuer reads what there is to know. The sale is a colleague's deal, so she sees the home but not the deal.
  for (const [size, options] of Object.entries({ laptop: {}, phone: PHONE })) {
    const valuer = await world.signIn(nora, options);
    await visit(valuer, `/calendar?event=${event.id}`);
    const dialog = valuer.getByRole("dialog");
    await expect(dialog.getByRole("heading", { name: "Before the visit" })).toBeVisible();
    await expect(dialog.getByRole("link", { name: "Vera Owner" })).toBeVisible();
    await expect(dialog.getByRole("heading", { name: "At this address before" })).toBeVisible();
    const before = dialog.locator(".cal-prep-list");
    await expect(before.getByRole("link", { name: "12 Elm Road", exact: true })).toHaveAttribute(
      "href",
      `/properties/${sold.id}`,
    );
    await expect(dialog.locator('a[href^="/support/inbox?ticket="]')).toBeVisible();
    await expect(dialog.getByText(/^Sold, /)).toBeVisible();
    await expect(dialog.getByRole("link", { name: "Sale of 12 Elm Road" })).toHaveCount(0);
    await looksRight(valuer, `the preparation of a valuation, ${size}`);
    if (SHOTS) await valuer.screenshot({ path: `${SHOTS}/preparation-${size}.png` });
    if (size === "phone") await fingerSized(valuer, "the preparation of a valuation on a phone");
    await valuer.keyboard.press("Escape");
    await expect(dialog).toHaveCount(0);
    await valuer.context().close();
  }
  await visit(admin, `/calendar?event=${event.id}`);
  const all = admin.getByRole("dialog");
  await expect(all.getByRole("link", { name: "Sale of 12 Elm Road" })).toBeVisible();
  await expect(all.getByText(/^Won, £310,000, /)).toBeVisible();
  await admin.evaluate(() => (document.documentElement.dataset.theme = "dark"));
  await looksRight(admin, "the preparation of a valuation with the earlier sale, dark");
  if (SHOTS) await admin.screenshot({ path: `${SHOTS}/preparation-admin-dark.png` });
  for (const width of [768, 1920]) {
    await admin.setViewportSize({ width, height: 1000 });
    await looksRight(admin, `the preparation of a valuation at ${width}`);
    if (SHOTS) await admin.screenshot({ path: `${SHOTS}/preparation-admin-${width}.png` });
  }
  // What a laptop shows at 200% zoom: the dialog scrolls and nothing is cut off.
  await admin.setViewportSize({ width: 640, height: 360 });
  await looksRight(admin, "the preparation of a valuation at 200% zoom");
  await all.getByRole("link", { name: "Sale of 12 Elm Road" }).scrollIntoViewIfNeeded();
  await expect(all.getByRole("link", { name: "Sale of 12 Elm Road" })).toBeInViewport();
  if (SHOTS) await admin.screenshot({ path: `${SHOTS}/preparation-admin-zoom.png` });
});
