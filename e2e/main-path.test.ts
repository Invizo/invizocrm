import { workspaceDb, workspaceTx } from "@/lib/db";
import { addStartingPipelines } from "@/lib/deals/pipelines";
import { makeHome, openAllWeek } from "@/tests/support/homes";
import { contextOf, makeRole } from "@/tests/support/people";
import { chatbotIn } from "./support/chatbot";
import { looksRight, PHONE, visit } from "./support/look";
import { ALWAYS, chatOn, expect, test } from "./support/world";

const LAPTOP = { viewport: { width: 1280, height: 800 } };
const day = new Date(Date.now() + 3 * 86_400_000).toISOString().slice(0, 10);
const numbers = (told: string[]) => [...told.join("\n").matchAll(/^\[(\d+)\]/gm)].map(([, n]) => Number(n));

for (const [size, options] of [
  ["a phone", PHONE],
  ["a laptop", LAPTOP],
] as const)
  test(`from the first chat message to the commission on ${size}`, async ({ world }) => {
    test.slow();
    await world.hours(ALWAYS);
    const db = workspaceDb(world.workspaceId);
    await db.workspace.update({ where: { id: world.workspaceId }, data: { country: "GB", currency: "GBP", timeZone: "UTC" } });
    await workspaceTx(world.workspaceId, (tx) => addStartingPipelines(tx, world.workspaceId));
    const boss = await world.person("Ada Boss", "admin");
    const sam = await world.person("Sam Agent", "agent", { roleIds: [await makeRole(world.workspaceId, "Agent")] });
    await openAllWeek(await contextOf(boss.id, world.workspaceId), sam.id);
    const home = await makeHome(world.workspaceId, "14 Harbour Street", {
      ...{ assignedToId: sam.id, purpose: "SALE", currency: "GBP", price: 455_000, area: "Leith" },
    });

    // A visitor asks in the chat, sees the home and books a viewing.
    const model = await chatbotIn(world, [
      {
        use: [["search_homes", { purpose: "SALE", places: ["leith"], priceMax: 460_000 }]],
        say: (told) => ({ answer: "This one fits.", used_sources: numbers(told) }),
      },
      {
        use: [["find_times", { home: home.id, from: day, days: 1 }]],
        say: (told) => ({ answer: "Which time suits you?", used_sources: numbers(told) }),
      },
      { use: [["book_viewing", { home: home.id, day, time: "09:00", name: "Priya Raman", email: "priya@example.com" }]] },
    ]);
    const site = await world.site();
    const visitor = await world.browser(options);
    await visitor.goto(site.url);
    const chat = chatOn(visitor);
    await chat.open();
    await chat.say("A house to buy in Leith, up to 460000");
    await expect(chat.frame.getByRole("link", { name: /14 Harbour Street/ })).toBeVisible();
    await chat.say("Can I see it? I am Priya Raman, priya@example.com");
    await chat.frame.getByRole("group", { name: "Free times" }).getByRole("button", { name: /9:00/ }).click();
    const question = chat.frame.getByRole("group", { name: /14 Harbour Street.*Priya Raman/s });
    await question.getByRole("button", { name: "Yes" }).click();
    await expect(chat.frame.getByText(/booked/i)).toBeVisible();
    await model.close();

    // The agent of the home finds the person on the first page and the viewing in the lead.
    const agent = await world.signIn(sam, options);
    await visit(agent, "/today");
    await expect(agent.getByRole("link", { name: /Priya Raman/ }).first()).toBeVisible();
    await looksRight(agent, "Today with the new lead");
    await agent
      .getByRole("link", { name: /Priya Raman/ })
      .first()
      .click();
    const lead = await db.lead.findFirstOrThrow();
    expect(lead).toMatchObject({ name: "Priya Raman", assignedToId: sam.id, wants: "BUY" });
    await visit(agent, `/leads/${lead.id}`);
    await expect(agent.getByRole("heading", { level: 1, name: "Priya Raman" })).toBeVisible();
    await expect(agent.getByText(/Viewing/).first()).toBeVisible();
    await looksRight(agent, "the lead");

    // It becomes a contact with a deal.
    await agent.getByRole("button", { name: "Convert to contact" }).click();
    const convert = agent.getByRole("dialog", { name: "Convert to contact" });
    await convert.getByLabel("A deal").check();
    await convert.getByLabel("In the pipeline").selectOption({ label: "Buying" });
    await looksRight(agent, "converting the lead");
    await convert.getByRole("button", { name: "Convert", exact: true }).click();
    await expect(agent).toHaveURL(/\/contacts\//);
    const deal = await db.deal.findFirstOrThrow();
    expect(deal).toMatchObject({ propertyId: home.id, assignedToId: sam.id });

    // An offer comes in and is accepted.
    await visit(agent, `/deals/${deal.id}`);
    await expect(agent.getByRole("link", { name: /14 Harbour Street/ }).first()).toBeVisible();
    await agent.getByRole("button", { name: "Record an offer" }).click();
    const offer = agent.getByRole("dialog", { name: "Record an offer" });
    await offer.getByLabel("Amount (GBP)").fill("450000");
    await expect(offer.getByText("Priya Raman"), "the buyer is already chosen").toBeVisible();
    await looksRight(agent, "recording an offer");
    await offer.getByRole("button", { name: "Save" }).click();
    await expect(offer).toHaveCount(0);
    await agent.getByRole("button", { name: "Accept", exact: true }).click();
    const accept = agent.getByRole("dialog", { name: "Accept the offer of £450,000" });
    await looksRight(agent, "accepting the offer");
    await accept.getByRole("button", { name: "Accept" }).click();
    await expect(accept).toHaveCount(0);
    await expect(agent.getByText("Get the offer confirmation")).toBeVisible();
    expect((await db.property.findUniqueOrThrow({ where: { id: home.id } })).status).toBe("UNDER_OFFER");

    // The deal closes.
    await agent.getByRole("button", { name: "Other stages" }).click();
    await agent.getByRole("menuitem", { name: "Move to Bought" }).click();
    const close = agent.getByRole("dialog", { name: /^Close .* as won$/ });
    await expect(close.getByLabel("Final price (GBP)")).toHaveValue("450000");
    await looksRight(agent, "closing the deal");
    await close.getByRole("button", { name: "Close as won" }).click();
    await expect(agent.getByText(/Closed for £450,000/)).toBeVisible();
    expect((await db.property.findUniqueOrThrow({ where: { id: home.id } })).status).toBe("SOLD");

    // The office sets the commission, and the agent sees the own share.
    const office = await world.signIn(boss, options);
    await visit(office, `/deals/${deal.id}`);
    await office.getByRole("button", { name: "Set commission" }).click();
    const commission = office.getByRole("dialog", { name: "Commission" });
    await commission.getByLabel("Percent of the price").fill("2");
    await commission.getByLabel("Percent", { exact: true }).fill("60");
    await commission.getByRole("button", { name: "Add a share" }).click();
    await commission.getByLabel("Who").last().selectOption({ label: "Agent" });
    await commission.getByLabel("Agent", { exact: true }).selectOption({ label: "Sam Agent" });
    await commission.getByLabel("Percent", { exact: true }).last().fill("40");
    await expect(commission.getByText("Adds up to 100 percent.")).toBeVisible();
    await looksRight(office, "the commission form");
    await commission.getByRole("button", { name: "Save" }).click();
    await expect(office.getByText("2 percent of the price, £9,000")).toBeVisible();
    await expect(office.getByRole("cell", { name: "£3,600" })).toBeVisible();
    await expect(office.getByText(/Closing date:/)).toBeVisible();
    await expect(office.getByText(/T00:00/), "no raw date in the timeline").toHaveCount(0);
    await looksRight(office, "the closed deal with its commission");

    await visit(agent, `/deals/${deal.id}`);
    await expect(agent.getByRole("cell", { name: "Your share" })).toBeVisible();
    await expect(agent.getByRole("cell", { name: "£3,600" })).toBeVisible();
    await expect(agent.getByText("£9,000"), "the total stays with the office").toHaveCount(0);
    await looksRight(agent, "the closed deal for the agent");
  });
