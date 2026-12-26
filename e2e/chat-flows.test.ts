import { workspaceDb } from "@/lib/db";
import { createFlow, publishFlow, saveFlow } from "@/lib/support-flows/store";
import { makeHome, openAllWeek } from "@/tests/support/homes";
import { contextOf, makeRole } from "@/tests/support/people";
import { looksRight, PHONE, visit } from "./support/look";
import { ALWAYS, chatOn, expect, test } from "./support/world";

test("a manager builds a flow with properties and a viewing, and a visitor on a phone books through it", async ({ world }) => {
  await world.hours(ALWAYS);
  const db = workspaceDb(world.workspaceId);
  await db.workspace.update({ where: { id: world.workspaceId }, data: { country: "GB", currency: "GBP", timeZone: "UTC" } });
  const boss = await world.person("Ada Boss", "admin");
  const agent = await world.person("Sam Agent", "agent", { roleIds: [await makeRole(world.workspaceId, "Agent")] });
  await openAllWeek(await contextOf(boss.id, world.workspaceId), agent.id);
  const own = { assignedToId: agent.id, currency: "GBP", purpose: "RENT", area: "Station Quarter" } as const;
  const row = await makeHome(world.workspaceId, "3 Platform Row", { ...own, price: 1_400 });
  await makeHome(world.workspaceId, "9 Signal Court", { ...own, price: 1_350 });
  await makeHome(world.workspaceId, "1 Tower Place", { ...own, price: 2_900 });

  const manager = await world.signIn(await world.person("Mia Manager", "manager"));
  await visit(manager, `/support/websites/${world.websiteId}/bot`);
  await manager.getByRole("tab", { name: /^Flows/ }).click();
  await manager.getByLabel("Name of the new flow").fill("Rentals");
  await manager.getByRole("button", { name: "Create flow" }).click();
  const step = (n: number) => manager.locator(".support-flow-step").nth(n - 1);
  const add = (type: string) => manager.getByLabel("Add a step after the last step").selectOption({ label: type });
  await step(1).getByLabel("Message").fill("Welcome. These are near the station.");
  await add("Show properties");
  await step(2).getByLabel("Message").fill("Up to 1,500 a month:");
  await step(2).getByLabel("For sale or for rent").selectOption("For rent");
  await step(2).getByLabel("Area, city or postal code").fill("Station Quarter");
  await step(2).getByLabel("Price up to (GBP)").fill("1500");
  await add("Offer viewing times");
  await step(3).getByLabel("Message").fill("Which one would you like to see?");

  // Nothing after the viewing: refused, with the step marked.
  await manager.getByRole("button", { name: "Publish" }).click();
  await expect(manager.getByText(/has nothing after it/)).toBeVisible();
  await expect(step(3)).toHaveAttribute("data-problem", "true");
  await add("Finish");
  await expect(manager.getByText("4 of 60 steps", { exact: false })).toBeVisible();
  await manager.getByRole("button", { name: "Try the draft" }).click();
  await expect(manager.getByLabel("Preview conversation").getByText(/Station Quarter/)).toBeVisible();
  await manager.getByRole("button", { name: "Book a viewing" }).click();
  expect(await db.supportTicket.count()).toBe(0);
  await looksRight(manager, "the flow editor");
  await manager.getByRole("button", { name: "Publish" }).click();
  await expect(manager.getByText("Published. New conversations get this version.")).toBeVisible();

  const site = await world.site();
  const page = await world.browser(PHONE);
  await page.goto(site.url);
  const { frame, open, say } = chatOn(page);
  await open();
  await expect(frame.getByText("Up to 1,500 a month:")).toBeVisible();
  await expect(frame.getByRole("link", { name: /9 Signal Court/ })).toBeVisible();
  await expect(frame.getByRole("link", { name: /1 Tower Place/ })).toHaveCount(0);
  await looksRight(page, "homes offered by a flow");
  await frame.getByRole("button", { name: /3 Platform Row/ }).click();
  const times = frame.getByRole("group", { name: "Free times" });
  await expect(times.getByRole("button").first()).toBeInViewport();
  await looksRight(page, "times offered by a flow");
  await page.reload();
  await open();
  await expect(times.getByRole("button").first(), "the times are still there after a reload").toBeVisible();
  const chosen = times.getByRole("button", { name: /9:00/ }).first();
  await chosen.click();
  await say("Ann Lee");
  await say("not a number");
  await expect(frame.getByText(/valid email address or phone number/i)).toBeVisible();
  await say("ann.lee@example.com");
  await expect(frame.getByText(/Shall I book a viewing of 3 Platform Row.*Ann Lee.*ann\.lee@example\.com/s)).toBeVisible();
  await looksRight(page, "a flow asking for a yes");
  await frame.getByRole("button", { name: "Yes, go ahead" }).click();
  await expect(frame.getByText(/is booked for/)).toBeVisible();
  const event = await db.event.findFirstOrThrow({ where: { propertyId: row.id } });
  expect([event.source, event.agentIds]).toEqual(["chatbot", [agent.id]]);

  await visit(manager, `/support/websites/${world.websiteId}/bot`);
  await manager.getByRole("tab", { name: /^Flows/ }).click();
  await expect(manager.getByText("Leads saved: 1. Visits booked: 1.")).toBeVisible();
});

test("the order of the flows decides which one starts, and the editor shows where visitors left", async ({ world }) => {
  const make = async (name: string, detail: "phone" | "answer") => {
    const { id } = await createFlow(world.tenant, name);
    const steps = [
      { id: "ask", type: "ask", text: `${name}: your answer?`, detail },
      { id: "hand", type: "person" },
    ];
    await saveFlow(world.tenant, id, { draft: { trigger: { type: "new" }, steps } });
    await publishFlow(world.tenant, id);
    return id;
  };
  const [first] = [await make("Phone first", "phone"), await make("Question first", "answer")];
  const db = workspaceDb(world.workspaceId);
  const { publishedVersionId } = await db.supportFlow.findUniqueOrThrow({ where: { id: first } });
  const ticket = await db.supportTicket.create({
    data: { ...world.tenant, number: 1, subject: "Left", channel: "CHAT", visitorKey: "left", tags: [] } as never,
  });
  const long = new Date(Date.now() - 3 * 86_400_000);
  await db.supportFlowRun.create({
    data: {
      ...{ ...world.tenant, flowId: first, versionId: publishedVersionId!, ticketId: ticket.id, status: "RUNNING" },
      ...{ state: { name: "Phone first", at: "ask", log: [], opened: null }, startedAt: long, updatedAt: long },
    },
  });

  const manager = await world.signIn(await world.person("Mia Manager", "manager"), PHONE);
  await visit(manager, `/support/websites/${world.websiteId}/bot`);
  await manager.getByRole("tab", { name: /^Flows/ }).click();
  await expect(manager.getByText("Never starts, because “Phone first” above it", { exact: false })).toBeVisible();
  await looksRight(manager, "the list of flows on a phone");
  await manager.getByRole("button", { name: "Move Question first up" }).click();
  await expect(manager.getByText("Never starts, because “Question first” above it", { exact: false })).toBeVisible();
  await manager.getByRole("button", { name: "Edit Phone first" }).click();
  await expect(manager.getByText("1 visitor left here")).toBeVisible();
  await looksRight(manager, "the flow editor on a phone");

  await world.hours(ALWAYS);
  const site = await world.site();
  const visitor = await world.browser();
  await visitor.goto(site.url);
  await chatOn(visitor).open();
  await expect(chatOn(visitor).frame.getByText("Question first: your answer?")).toBeVisible();
});
