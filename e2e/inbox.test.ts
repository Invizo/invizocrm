import type { Page } from "@playwright/test";
import { looksRight, PHONE, PICTURE, visit } from "./support/look";
import { createArticle, createCollection, setArticleStatus } from "@/lib/support/help";
import { workspaceDb } from "@/lib/db";
import { ALWAYS, chatOn, expect, test, type World } from "./support/world";

const thread = (page: Page) => page.getByRole("region", { name: "Conversation", exact: true });
const list = (page: Page) => page.getByRole("region", { name: "Conversations", exact: true });
const box = (page: Page) => page.locator("#ticket-message");
const answer = async (page: Page, text: string) => {
  await box(page).fill(text);
  await thread(page)
    .getByRole("button", { name: /^(Send reply|Add note)$/ })
    .click();
};

/** Two colleagues with the inbox open and a visitor in the chat of the agency's website. */
async function office(world: World) {
  await world.hours(ALWAYS);
  const [ana, ben] = [await world.person("Ana Agent", "agent"), await world.person("Ben Agent", "agent")];
  const [anaPage, benPage] = [await world.signIn(ana), await world.signIn(ben)];
  await Promise.all([visit(anaPage, "/support/inbox"), visit(benPage, "/support/inbox")]);
  const site = await world.site();
  const visitor = await world.browser();
  await visitor.goto(`${site.url}/homes/14-harbour-street`);
  const chat = chatOn(visitor);
  await chat.open();
  return { ana, ben, anaPage, benPage, visitor, chat, site };
}

test("two people and a visitor see each other's words without reloading", async ({ world }) => {
  const { anaPage, benPage, chat } = await office(world);
  await chat.say("Does the house have a garden?");
  for (const page of [anaPage, benPage])
    await expect(list(page).getByRole("link", { name: /Does the house have a garden/ })).toBeVisible();
  for (const page of [anaPage, benPage]) {
    await list(page)
      .getByRole("link", { name: /Does the house have a garden/ })
      .click();
    await expect(box(page)).toBeVisible();
  }
  await expect(thread(anaPage).getByText("The visitor has the chat open and sees this at once.")).toBeVisible();

  await Promise.all([
    box(benPage).pressSequentially("Yes, it has a garden, and also", { delay: 300 }),
    expect(thread(anaPage).getByText("Ben Agent is writing a reply too")).toBeVisible(),
    expect(chat.frame.getByRole("status", { name: "Support is typing" })).toBeVisible(),
  ]);
  await answer(anaPage, "Yes, a **south facing** garden of 40 m².");
  await expect(chat.frame.locator("strong", { hasText: "south facing" })).toBeVisible();
  await expect(thread(benPage).getByText("south facing")).toBeVisible();

  await thread(benPage).getByRole("button", { name: "Internal note" }).click();
  await box(benPage).fill("The seller is at the house on Monday. ");
  await thread(benPage).getByRole("combobox", { name: "Mention a person" }).selectOption({ label: "Ana Agent" });
  await thread(benPage).getByRole("button", { name: "Add note" }).click();
  await expect(thread(anaPage).getByText("The seller is at the house on Monday.")).toBeVisible();
  await expect(chat.frame.getByText("The seller is at the house"), "a note never reaches the visitor").toHaveCount(0);
  await visit(anaPage, "/support/inbox?view=mentions");
  await expect(list(anaPage).getByRole("link", { name: /Does the house have a garden/ })).toBeVisible();

  await Promise.all([
    chat.frame
      .getByRole("textbox", { name: /^(Message|Ask a question)/ })
      .pressSequentially("Thank you very much", { delay: 300 }),
    expect(thread(benPage).getByText(/is typing$/)).toBeAttached(),
  ]);
  await thread(benPage).getByRole("button", { name: "Reply", exact: true }).click();
  await thread(benPage).locator('input[type="file"]').setInputFiles(PICTURE);
  await answer(benPage, "This is the kitchen.");
  await expect(chat.frame.getByRole("img", { name: "kitchen.png" })).toBeVisible();
  await looksRight(benPage, "inbox with a conversation");
});

test("solving, reopening, snoozing and acting on several conversations", async ({ world }) => {
  const { anaPage, chat, site } = await office(world);
  await chat.say("Is parking included?");
  const other = await world.browser();
  await other.goto(site.url);
  await chatOn(other).open();
  await chatOn(other).say("When can I move in?");
  const [parking, moving] = [
    list(anaPage).getByRole("link", { name: /Is parking included/ }),
    list(anaPage).getByRole("link", { name: /When can I move in/ }),
  ];
  await expect(parking).toBeVisible();
  await expect(moving).toBeVisible();

  await list(anaPage)
    .getByLabel(/^Select all/)
    .check();
  await expect(anaPage.getByText("2 selected")).toBeVisible();
  await anaPage.getByLabel("Tag to add to the selected conversations").fill("spring");
  await anaPage.getByRole("button", { name: "Add tag" }).click();
  await expect(anaPage.getByText("2 tagged.")).toBeVisible();
  await list(anaPage)
    .getByLabel(/^Select all/)
    .check();
  await anaPage.getByRole("button", { name: "Assign to me" }).click();
  await expect(anaPage.getByText(/\d assigned\.|\d skipped/), "a new conversation may already be Ana's").toBeVisible();
  await visit(anaPage, "/support/inbox?view=mine");
  await expect(parking).toBeVisible();
  await expect(moving).toBeVisible();

  await parking.click();
  await thread(anaPage).getByRole("group", { name: "Status" }).getByRole("button", { name: "Solved" }).click();
  await expect(parking).toHaveCount(0);
  await chat.say("One more thing about parking");
  await expect(
    parking.or(list(anaPage).getByRole("link", { name: /One more thing about parking/ })),
    "a visitor's message opens it again",
  ).toBeVisible();

  await moving.click();
  await expect(thread(anaPage).getByRole("heading", { name: /When can I move in/ })).toBeVisible();
  await thread(anaPage).getByRole("combobox", { name: "Snooze" }).selectOption({ label: "For 3 hours" });
  await expect(thread(anaPage).getByText("Snoozed. It returns to the inbox in", { exact: false })).toBeVisible();
  await visit(anaPage, "/support/inbox?view=snoozed");
  await expect(moving).toBeVisible();
  await chatOn(other).say("I could move in May");
  await expect(
    moving.or(list(anaPage).getByRole("link", { name: /I could move in May/ })),
    "a visitor's message ends the snooze",
  ).toHaveCount(0);
  await looksRight(anaPage, "inbox without a match");
});

test("a reply that could not be saved stays in the box, and a lost connection is said", async ({ world }) => {
  const { anaPage, chat } = await office(world);
  await chat.say("Are pets allowed?");
  await list(anaPage)
    .getByRole("link", { name: /Are pets allowed/ })
    .click();
  await anaPage.route(/\/api\/support\//, (route) => route.abort("connectionrefused"));
  await answer(anaPage, "Cats are fine.");
  await expect(thread(anaPage).getByRole("alert")).toBeVisible();
  await expect(box(anaPage)).toHaveValue("Cats are fine.");
  await anaPage.unrouteAll();
  await thread(anaPage).getByRole("button", { name: "Send reply" }).click();
  await expect(chat.frame.getByText("Cats are fine.")).toHaveCount(1);
  await expect(box(anaPage)).toHaveValue("");

  // A new page whose live connection never opens still hears the visitor.
  await anaPage.route(/\/api\/support\/(stream|live|events)/, (route) => route.abort("connectionrefused"));
  await anaPage.reload();
  await expect(anaPage.getByText("Live updates stopped. Reconnecting", { exact: false })).toBeVisible({ timeout: 30_000 });
  await chat.say("And a small dog?");
  await expect(thread(anaPage).getByText("And a small dog?")).toBeVisible({ timeout: 30_000 });
});

test("the inbox on a phone goes from the list to the conversation and back", async ({ world }) => {
  const { ana, chat } = await office(world);
  await chat.say("Is there a lift?");
  const phone = await world.signIn(ana, PHONE);
  await visit(phone, "/support/inbox");
  await looksRight(phone, "inbox list on a phone");
  await list(phone)
    .getByRole("link", { name: /Is there a lift/ })
    .click();
  await expect(box(phone)).toBeVisible();
  await expect(list(phone)).toBeHidden();
  await looksRight(phone, "conversation on a phone");
  await answer(phone, "Yes, to every floor.");
  await expect(chat.frame.getByText("Yes, to every floor.")).toBeVisible();
  await thread(phone).getByRole("link", { name: "Back" }).click();
  await expect(list(phone)).toBeVisible();
});

test("filters, saved replies, help articles and the notice of an assignment", async ({ world }) => {
  const collection = await createCollection(world.tenant, { title: "Viewings" });
  const article = await createArticle(world.tenant, {
    title: "How a viewing works",
    body: "Meet the agent at the door.",
    collectionId: collection.id,
  });
  await setArticleStatus(world.tenant, article.id, "PUBLISHED");
  await workspaceDb(world.workspaceId).supportMacro.create({
    data: {
      workspaceId: world.workspaceId,
      name: "Viewing times",
      body: "Hello, {{agent_name}} here. We show homes until **7 pm**.",
    },
  });
  const { anaPage, benPage, chat } = await office(world);
  await chat.say("Can I see the house this evening?");
  const evening = list(anaPage).getByRole("link", { name: /this evening/ });
  await evening.click();

  await box(anaPage).fill("/view");
  await thread(anaPage)
    .getByRole("option", { name: /Viewing times/ })
    .click();
  await expect(box(anaPage)).toHaveValue(/Hello, Ana( Agent)? here\./);
  await thread(anaPage).getByRole("button", { name: "Send reply" }).click();
  await expect(chat.frame.locator("strong", { hasText: "7 pm" })).toBeVisible();

  await anaPage.getByRole("searchbox", { name: "Search articles" }).fill("viewing");
  await anaPage.getByRole("button", { name: /How a viewing works.*Insert link in the reply/ }).click();
  await expect(box(anaPage)).toHaveValue(/\/help\/.+\/articles\/how-a-viewing-works/);
  await thread(anaPage).getByRole("button", { name: "Send reply" }).click();
  await expect(chat.frame.getByRole("link", { name: /how-a-viewing-works/ })).toHaveAttribute("rel", /noopener/);

  await thread(anaPage).getByRole("combobox", { name: "Priority" }).selectOption({ label: "High" });
  await thread(anaPage)
    .getByRole("combobox", { name: /^Assign/ })
    .selectOption({ label: "Ben Agent" });
  await benPage.getByRole("button", { name: /^Notifications, 1/ }).click();
  const notice = benPage.getByRole("region", { name: "Notifications" }).getByRole("listitem").filter({ hasText: "this evening" });
  await expect(notice.getByRole("link", { name: /^Assigned to you/ })).toHaveAttribute("href", /\/support\/inbox\?ticket=/);

  await visit(benPage, "/support/inbox?view=mine&priority=HIGH");
  await expect(list(benPage).getByRole("link", { name: /this evening/ })).toBeVisible();
  await visit(benPage, "/support/inbox?view=mine&priority=LOW");
  await expect(list(benPage).getByRole("link", { name: /this evening/ })).toHaveCount(0);
  await list(benPage)
    .getByRole("button", { name: /^Clear filters/ })
    .first()
    .click();
  await expect(list(benPage).getByRole("link", { name: /this evening/ })).toBeVisible();
  await looksRight(benPage, "inbox list after clearing filters");
});
