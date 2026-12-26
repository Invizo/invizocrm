import type { Page } from "@playwright/test";
import { systemDb, workspaceTx } from "@/lib/db";
import { createDeal } from "@/lib/deals/deals";
import { addStartingPipelines } from "@/lib/deals/pipelines";
import { DEFINITIONS } from "@/lib/records/definitions";
import { createRecord } from "@/lib/records/engine";
import { contextOf, makeRole, stamp } from "@/tests/support/people";
import { looksRight, PHONE, visit } from "./support/look";
import { ALWAYS, chatOn, expect, test, type World } from "./support/world";

const thread = (page: Page) => page.getByRole("region", { name: "Conversation", exact: true });
const list = (page: Page) => page.getByRole("region", { name: "Conversations", exact: true });
const details = (page: Page) => page.locator("#support-details");
const openIn = async (page: Page, words: RegExp) => {
  await visit(page, "/support/inbox");
  await list(page).getByRole("link", { name: words }).first().click();
  await expect(page.locator("#ticket-message")).toBeVisible();
};

/** A property on the market with its own public page. */
async function home(world: World, name: string, more: object = {}) {
  const slug = `${name.toLowerCase().replace(/\W+/g, "-")}-${stamp()}`;
  const row = await systemDb().property.create({
    data: {
      ...{ workspaceId: world.workspaceId, name, city: "Leith", currency: "GBP", price: 455000, status: "ACTIVE" },
      ...{ bedrooms: 3, bathrooms: 2, publicSlug: slug, publishedAt: new Date(), ...more },
    },
  });
  return { id: row.id, name, path: `/homes/${slug}` };
}
const agent = async (world: World, name: string) =>
  world.person(name, "agent", { roleIds: [await makeRole(world.workspaceId, "Agent")] });

test("the chat on a property page knows the property, and so does the inbox", async ({ world }) => {
  await world.hours(ALWAYS);
  const dana = await world.signIn(await world.person("Dana Admin", "admin"));
  const [harbour, quay] = [await home(world, "14 Harbour Street"), await home(world, "22 Quayside Walk", { price: 338000 })];
  const visitor = await world.browser();
  await visitor.goto(harbour.path);
  await expect(visitor.getByRole("heading", { level: 1 })).toBeVisible();
  await expect(visitor.getByRole("button", { name: "Open support chat" }), "no chat before a website is chosen").toHaveCount(0);

  await visit(dana, "/support/websites");
  await dana.getByLabel("Chat on property pages").selectOption({ label: "Harbour Homes" });
  await expect(dana.getByText("Chat on property pages saved.")).toBeVisible();
  await looksRight(dana, "the websites page with the property page chat");

  await visitor.goto(harbour.path);
  const chat = chatOn(visitor);
  await chat.open();
  const asked = chat.frame.getByRole("region", { name: "You are asking about" });
  await expect(asked).toContainText("14 Harbour Street");
  await expect(asked).toContainText("£455,000");
  await chat.say("Is it still available?");
  await expect(asked).toContainText("14 Harbour Street");

  await openIn(dana, /Is it still available/);
  await expect(details(dana).getByRole("heading", { name: "Asked about" })).toBeVisible();
  await expect(
    details(dana)
      .getByRole("link", { name: /14 Harbour Street/ })
      .first(),
  ).toBeVisible();
  await looksRight(dana, "the conversation with its property");

  await visitor.goto(quay.path);
  await chat.open();
  await chat.say("And does this one have parking?");
  await expect(asked).toContainText("22 Quayside Walk");
  await expect(thread(dana).getByText("The visitor is now on the page of 22 Quayside Walk.")).toBeVisible();
  await expect(
    details(dana)
      .getByRole("link", { name: /22 Quayside Walk/ })
      .first(),
  ).toBeVisible();

  const phone = await world.browser(PHONE);
  await phone.goto(harbour.path);
  await expect(phone.getByRole("button", { name: "Open support chat" })).toBeVisible();
  await looksRight(phone, "the property page with the chat button on a phone");
});

test("a lead, a viewing, a task and properties from the conversation reach the timeline", async ({ world }) => {
  await world.hours(ALWAYS);
  const harbour = await home(world, "14 Harbour Street");
  await home(world, "22 Quayside Walk", { price: 338000 });
  const ana = await world.signIn(await agent(world, "Ana Agent"));
  const site = await world.site();
  const visitor = await world.browser();
  await visitor.goto(`${site.url}/`);
  const chat = chatOn(visitor);
  await chat.open();
  await chat.say("I would like to see a house near the harbor.");
  await openIn(ana, /house near the harbor/);
  const panel = details(ana);

  await panel.getByRole("button", { name: "Create lead" }).click();
  const lead = ana.getByRole("dialog", { name: "Create lead" });
  await lead.getByLabel("Name").fill("Priya Raman");
  await lead.getByRole("button", { name: "Create lead" }).click();
  await expect(lead.getByText(/phone|email/i).first(), "a lead without a way to reach them is refused").toBeVisible();
  await lead.getByLabel("Email").fill("priya@example.com");
  await lead.getByRole("button", { name: "Create lead" }).click();
  await expect(panel.getByRole("link", { name: "Priya Raman" })).toBeVisible();

  await panel.getByRole("button", { name: "Book viewing" }).click();
  const viewing = ana.getByRole("dialog", { name: "Book event" });
  await viewing.getByRole("textbox", { name: "Property" }).fill("Harbour");
  await viewing.getByRole("button", { name: /^14 Harbour Street/ }).click();
  await viewing.getByRole("button", { name: /^Book/ }).click();
  await expect(viewing).toHaveCount(0);
  await expect(panel.getByRole("button", { name: "14 Harbour Street" })).toBeVisible();

  await panel.getByRole("button", { name: "Add task" }).click();
  const task = ana.getByRole("dialog", { name: "Add task" });
  await task.getByLabel("What has to be done").fill("Send the brochure");
  await task.locator("button[type=submit]").click();
  await expect(task).toHaveCount(0);

  await thread(ana).getByRole("button", { name: "Send a property" }).click();
  const picker = ana.getByRole("dialog", { name: "Send a property" });
  await picker.getByLabel("Search").fill("harbour");
  await picker.getByRole("button", { name: "Add 14 Harbour Street" }).click();
  await expect(picker.getByRole("button", { name: "Add 22 Quayside Walk" })).toHaveCount(0);
  await looksRight(ana, "choosing properties");
  await picker.getByRole("button", { name: "Done" }).click();
  await expect(thread(ana).getByRole("list", { name: "Properties in this reply" })).toContainText("14 Harbour Street");
  await ana.locator("#ticket-message").fill("This one is close to the water.");
  await thread(ana).getByRole("button", { name: "Send reply" }).click();
  await expect(chat.frame.getByText("This one is close to the water.")).toBeVisible();
  const card = chat.frame.getByRole("link", { name: /14 Harbour Street/ });
  await expect(card).toHaveAttribute("href", new RegExp(`${harbour.path}$`));
  await expect(chat.frame.getByText("£455,000")).toBeVisible();
  await expect(chat.frame.getByText("3 bedrooms", { exact: false })).toBeVisible();
  await looksRight(ana, "the conversation with a linked lead");

  await panel.getByRole("link", { name: "Priya Raman" }).click();
  await expect(ana.getByRole("heading", { level: 1, name: "Priya Raman" })).toBeVisible();
  for (const words of [
    "Send the brochure",
    "Sent in a conversation: 14 Harbour Street",
    "I would like to see a house near the harbor.",
  ])
    await expect(ana.getByText(words).first(), words).toBeVisible();
  await expect(ana.getByText(/Viewing/).first()).toBeVisible();
});

test("the panel shows what a person has going on, but only to those who may open them", async ({ world }) => {
  await world.hours(ALWAYS);
  const quay = await home(world, "22 Quayside Walk");
  const ana = await agent(world, "Ana Agent");
  const by = await contextOf(ana.id, world.workspaceId);
  const grace = await createRecord(by, DEFINITIONS.contacts, { name: "Grace Okafor", emails: ["grace@example.com"] });
  await createRecord(by, DEFINITIONS.requests, { name: "Flat in Leith", kind: "BUY", contactId: grace });
  await workspaceTx(world.workspaceId, (db) => addStartingPipelines(db, world.workspaceId));
  await createDeal(by, { name: "Quayside for Grace", contacts: [{ contactId: grace, part: "buyer" }], propertyId: quay.id });

  const visitor = await world.browser();
  const site = await world.site();
  await visitor.goto(`${site.url}/`);
  const chat = chatOn(visitor);
  await chat.open();
  await chat.say("When can I get the keys?");
  await expect.poll(() => systemDb().supportTicket.count({ where: { workspaceId: world.workspaceId } })).toBe(1);
  await systemDb().supportTicket.updateMany({
    where: { workspaceId: world.workspaceId },
    data: { requesterEmail: "grace@example.com", requesterName: "Grace" },
  });

  const page = await world.signIn(ana);
  await openIn(page, /When can I get the keys/);
  await details(page).getByRole("button", { name: "Link to Grace Okafor" }).click();
  await expect(details(page).getByRole("link", { name: "Grace Okafor" })).toBeVisible();
  for (const name of ["Flat in Leith", "Quayside for Grace"])
    await expect(details(page).getByRole("link", { name: new RegExp(name) }), name).toBeVisible();
  await looksRight(page, "the panel with requests and deals");

  const alex = await world.signIn(await world.person("Alex Assistant", "junior"));
  await openIn(alex, /When can I get the keys/);
  await expect(details(alex).getByText("Linked to someone you cannot open.", { exact: false })).toBeVisible();
  await expect(details(alex).getByText("Flat in Leith")).toHaveCount(0);
  await expect(details(alex).getByRole("button", { name: /Create lead|Book viewing|Find a person|Change the link/ })).toHaveCount(
    0,
  );
});

test("a waiting conversation is on Today until a colleague answers", async ({ world }) => {
  await world.hours(ALWAYS);
  const [ana, ben] = [await agent(world, "Ana Agent"), await agent(world, "Ben Agent")];
  const visitor = await world.browser();
  const site = await world.site();
  await visitor.goto(`${site.url}/`);
  const chat = chatOn(visitor);
  await chat.open();
  await chat.say("Can I bring my dog?");
  await expect.poll(() => systemDb().supportTicket.count({ where: { workspaceId: world.workspaceId } })).toBe(1);
  await systemDb().supportTicket.updateMany({ where: { workspaceId: world.workspaceId }, data: { assigneeId: ana.id } });

  const today = await world.signIn(ana);
  await visit(today, "/");
  const reply = today.getByRole("link", { name: /^Reply/ });
  await expect(reply).toBeVisible();
  await looksRight(today, "Today with a waiting conversation");
  const other = await world.signIn(ben);
  await openIn(other, /Can I bring my dog/);
  await other.locator("#ticket-message").fill("Yes, dogs are welcome.");
  await thread(other).getByRole("button", { name: "Send reply" }).click();
  await expect(chat.frame.getByText("Yes, dogs are welcome.")).toBeVisible();
  await expect(reply, "it leaves the list without a reload").toHaveCount(0, { timeout: 40_000 });
});
