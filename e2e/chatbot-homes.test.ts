import { workspaceDb } from "@/lib/db";
import { makeHome, openAllWeek } from "@/tests/support/homes";
import { contextOf, makeRole } from "@/tests/support/people";
import { chatbotIn } from "./support/chatbot";
import { looksRight, PHONE } from "./support/look";
import { ALWAYS, chatOn, expect, test } from "./support/world";

const day = new Date(Date.now() + 3 * 86_400_000).toISOString().slice(0, 10);
const numbers = (told: string[]) => [...told.join("\n").matchAll(/^\[(\d+)\]/gm)].map(([, n]) => Number(n));

test("a visitor on a phone finds a home, picks a free time and books a viewing in the chat", async ({ world }) => {
  await world.hours(ALWAYS);
  const db = workspaceDb(world.workspaceId);
  await db.workspace.update({ where: { id: world.workspaceId }, data: { country: "GB", currency: "GBP", timeZone: "UTC" } });
  const boss = await world.person("Ada Boss", "admin");
  const agent = await world.person("Sam Agent", "agent", { roleIds: [await makeRole(world.workspaceId, "Agent")] });
  await openAllWeek(await contextOf(boss.id, world.workspaceId), agent.id);
  const home = await makeHome(world.workspaceId, "3 Platform Row", {
    ...{ assignedToId: agent.id, purpose: "RENT", currency: "GBP", price: 1_400, area: "Station Quarter" },
  });
  const model = await chatbotIn(world, [
    {
      use: [["search_homes", { purpose: "RENT", places: ["station"], bedroomsMin: 2, priceMax: 1500 }]],
      say: (told) => ({ answer: "This one fits.", used_sources: numbers(told) }),
    },
    {
      use: [["find_times", { home: home.id, from: day, days: 1 }]],
      say: (told) => ({ answer: "Which time suits you?", used_sources: numbers(told) }),
    },
    { use: [["book_viewing", { home: home.id, day, time: "09:00", name: "Ann Lee", email: "ann.lee@example.com" }]] },
  ]);

  const site = await world.site();
  const page = await world.browser(PHONE);
  await page.goto(site.url);
  const { frame, open, say } = chatOn(page);
  await open();
  await say("A two bedroom flat near the station under 1500 a month");
  const card = frame.getByRole("link", { name: /3 Platform Row/ });
  await expect(card).toBeVisible();
  await expect(frame.getByText("£1,400 a month")).toBeVisible();
  expect(await card.getAttribute("href")).toContain(home.publicSlug);

  await say("Can I see it? I am Ann Lee, ann.lee@example.com");
  const times = frame.getByRole("group", { name: "Free times" });
  await expect(times.getByRole("button").first(), "the times are in view without scrolling").toBeInViewport();
  await looksRight(page, "free times in the chat");
  await times.getByRole("button", { name: /9:00/ }).click();

  const question = frame.getByRole("group", { name: /3 Platform Row.*Ann Lee/s });
  await expect(question).toBeVisible();
  await expect(times, "times that are no longer the question are gone").toHaveCount(0);
  expect(await db.event.count({ where: { propertyId: home.id } })).toBe(0);
  await looksRight(page, "a question to confirm in the chat");
  await expect(question.getByRole("button", { name: "Yes" })).toBeInViewport();
  await question.getByRole("button", { name: "Yes" }).click();
  await expect(frame.getByText(/booked/i)).toBeVisible();
  await expect(question).toHaveCount(0);

  const viewing = await db.event.findFirstOrThrow({ where: { propertyId: home.id } });
  expect(viewing.startsAt.toISOString()).toBe(`${day}T09:00:00.000Z`);
  expect(viewing.agentIds).toEqual([agent.id]);
  expect(model.seen.at(-1)!.tools!.map((tool) => tool.function.name)).toContain("book_viewing");
  await model.close();
});

test("when the AI service is down the visitor hears that a person will reply, and the team has the conversation", async ({
  world,
}) => {
  await world.hours(ALWAYS);
  const model = await chatbotIn(world, [{ fail: true }]);
  const site = await world.site();
  const page = await world.browser();
  await page.goto(site.url);
  const chat = chatOn(page);
  await chat.open();
  await chat.say("When does the office open?");
  await expect(chat.frame.getByText(/(person|team|someone).*(reply|answer|get back)/i).first()).toBeVisible();
  await expect(chat.frame.getByText(/error|HTTP|500/i)).toHaveCount(0);
  const ticket = await workspaceDb(world.workspaceId).supportTicket.findFirstOrThrow();
  expect(ticket.status).toBe("OPEN");
  await model.close();
});
