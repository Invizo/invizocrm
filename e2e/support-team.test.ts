import type { Page } from "@playwright/test";
import { looksRight, PHONE, visit } from "./support/look";
import { ALWAYS, chatOn, expect, test, type World } from "./support/world";

const thread = (page: Page) => page.getByRole("region", { name: "Conversation", exact: true });
const list = (page: Page) => page.getByRole("region", { name: "Conversations", exact: true });
const personRow = (page: Page, name: string) => page.getByRole("row", { name: new RegExp(`^${name}`) });

/** A visitor who has just asked something in the chat of the agency's website. */
async function visitorAsks(world: World, url: string, question: string) {
  const page = await world.browser();
  await page.goto(url);
  const chat = chatOn(page);
  await chat.open();
  await chat.say(question);
  return chat;
}

test("a junior sees only their own work and passes a conversation upward with a note", async ({ world }) => {
  await world.hours(ALWAYS);
  const junior = await world.signIn(await world.person("Alex Assistant", "junior"));
  await visit(junior, "/support/inbox");
  const site = await world.site();
  const chat = await visitorAsks(world, site.url, "Can the price be discussed?");
  const question = list(junior).getByRole("link", { name: /Can the price be discussed/ });
  await expect(question).toBeVisible();
  await question.click();
  await expect(thread(junior).getByRole("heading", { name: /Can the price be discussed/ })).toBeVisible();
  const address = junior.url();

  const manager = await world.signIn(await world.person("Mona Manager", "manager"));
  await visit(manager, "/support/inbox?view=mine");
  await junior.getByRole("button", { name: "Pass upward" }).click();
  await junior.getByRole("combobox", { name: "Pass to" }).selectOption({ label: "A manager" });
  const send = junior.getByRole("button", { name: "Pass upward" });
  await expect(send, "it needs a note").toBeDisabled();
  await junior
    .getByRole("textbox", { name: /^Why do you pass it on/ })
    .fill("They want to offer 10% less. I have not answered yet.");
  await send.click();
  await expect(question, "it leaves the junior's list").toHaveCount(0);

  const passed = list(manager).getByRole("link", { name: /Can the price be discussed/ });
  await expect(passed).toBeVisible();
  await passed.click();
  const note = thread(manager).locator(".support-passed");
  await expect(note, "the note comes before the conversation").toHaveText(
    "Alex Assistant passed this to a manager: They want to offer 10% less. I have not answered yet.",
  );
  await looksRight(manager, "a conversation that was passed on");

  await visit(junior, address);
  await expect(junior.getByText("They want to offer 10% less", { exact: false }), "nor does its address open it").toHaveCount(0);
  await expect(junior.getByText("Can the price be discussed", { exact: false })).toHaveCount(0);

  await thread(manager).locator("#ticket-message").fill("Yes, please send us your offer.");
  await thread(manager).getByRole("button", { name: "Send reply" }).click();
  await expect(chat.frame.getByText("Yes, please send us your offer.")).toBeVisible();
  await expect(note, "it is gone once the visitor has an answer").toHaveCount(0);
});

test("a manager gives access, sets the capacity and takes access away again", async ({ world }) => {
  await world.hours(ALWAYS);
  const [mona, sam] = [await world.person("Mona Manager", "manager"), await world.person("Sam Agent", null)];
  const manager = await world.signIn(mona);
  await visit(manager, "/support/team");
  await expect(personRow(manager, "Sam Agent")).toHaveCount(0);
  await looksRight(manager, "the support team");

  await manager.getByRole("button", { name: "Give support access" }).click();
  const dialog = manager.getByRole("dialog");
  await dialog.getByRole("combobox", { name: "Person" }).selectOption({ label: "Sam Agent" });
  await dialog.getByRole("combobox", { name: "Level" }).selectOption({ label: "Agent" });
  await dialog.getByRole("button", { name: "Give support access" }).click();
  await expect(manager.getByText("Sam Agent now has support access as Agent.")).toBeVisible();
  await expect(personRow(manager, "Sam Agent")).toContainText("Offline");

  // Mona takes nothing herself, so a new conversation goes to Sam while Sam is online.
  await personRow(manager, "Mona Manager")
    .getByRole("button", { name: /^Actions for/ })
    .click();
  await manager.getByRole("menuitem", { name: "Change capacity" }).click();
  await dialog.getByLabel("Open conversations at once").fill("21");
  await expect(dialog.getByText("Enter a whole number from 0 to 20.")).toBeVisible();
  await dialog.getByLabel("Open conversations at once").fill("0");
  await dialog.getByRole("button", { name: "Save" }).click();
  await expect(manager.getByText("Saved for Mona Manager.")).toBeVisible();

  const agent = await world.signIn(sam);
  await visit(agent, "/support/inbox?view=mine");
  const site = await world.site();
  await visitorAsks(world, site.url, "Is there a lift?");
  const question = list(agent).getByRole("link", { name: /Is there a lift/ });
  await expect(question, "it reached Sam without anyone assigning it").toBeVisible();

  await visit(manager, "/support/team");
  await expect(personRow(manager, "Sam Agent")).toContainText("Online");
  await personRow(manager, "Sam Agent")
    .getByRole("button", { name: /^Actions for/ })
    .click();
  await manager.getByRole("menuitem", { name: "Take away support access" }).click();
  await expect(manager.getByText("Their 1 open conversation goes back to the shared queue.", { exact: false })).toBeVisible();
  await manager.getByRole("alertdialog").or(dialog).getByRole("button", { name: "Take away support access" }).click();
  await expect(manager.getByText("1 conversation went back to the shared queue.", { exact: false })).toBeVisible();
  await expect(personRow(manager, "Sam Agent")).toHaveCount(0);

  await visit(manager, "/support/inbox?view=unassigned");
  await expect(list(manager).getByRole("link", { name: /Is there a lift/ })).toBeVisible();
  await visit(agent, "/support/inbox");
  await expect(agent.getByText("Is there a lift", { exact: false }), "Sam no longer reaches the inbox").toHaveCount(0);
});

test("the team page on a phone, and not for juniors", async ({ world }) => {
  await world.person("Mona Manager", "manager");
  const boss = await world.signIn(await world.person("Dana Admin", "admin"), PHONE);
  await visit(boss, "/support/team");
  const level = boss.getByRole("group", { name: "Level" });
  await level.getByRole("button", { name: "Junior" }).click();
  await expect(boss.getByText("Answers their own and unassigned conversations and passes the rest upward.")).toBeVisible();
  await looksRight(boss, "the support team on a phone");

  // Juniors do not see how much work everyone has, so neither the entry nor the address opens the page for them.
  const junior = await world.signIn(await world.person("Alex Assistant", "junior"));
  await visit(junior, "/support/inbox");
  await expect(junior.getByRole("link", { name: "Team", exact: true })).toHaveCount(0);
  await junior.goto("/support/team");
  await expect(junior).not.toHaveURL(/support\/team/);
});
