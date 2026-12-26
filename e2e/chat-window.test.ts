import { createArticle, setArticleStatus } from "@/lib/support/help";
import { looksRight, PHONE, PICTURE } from "./support/look";
import { ALWAYS, chatOn, closedNow, expect, test } from "./support/world";

const shifts = (page: import("@playwright/test").Page) => page.evaluate(() => (window as unknown as { shifts: number }).shifts);

test("the chat opens on the agency's website without moving the page", async ({ world }) => {
  await world.hours(ALWAYS);
  const site = await world.site();
  const page = await world.browser();
  const problems: string[] = [];
  page.on("console", (line) => ["error", "warning"].includes(line.type()) && problems.push(line.text()));
  await page.goto(`${site.url}/homes/14-harbour-street`);
  const heading = await page.getByRole("heading", { name: "14 Harbour Street" }).boundingBox();
  const chat = chatOn(page);
  await chat.open();
  expect(await shifts(page)).toBe(0);
  expect(await page.getByRole("heading", { name: "14 Harbour Street" }).boundingBox()).toEqual(heading);

  await chat.say("Is it still available?");
  await expect(chat.frame.getByText("Is it still available?")).toBeVisible();

  await page.keyboard.press("Escape");
  await expect(page.locator('iframe[title="Support chat"]')).toBeHidden();
  await expect(page.getByRole("button", { name: "Open support chat" })).toBeFocused();
  expect(await shifts(page)).toBe(0);

  await page.goto(`${site.url}/`);
  await chat.open();
  await expect(chat.frame.getByText("Is it still available?"), "a returning visitor finds the conversation again").toBeVisible();
  expect(problems.filter((text) => !/hydrat|DevTools|HMR/i.test(text))).toEqual([]);
});

test("a website that is not allowed gets no chat and keeps working", async ({ world }) => {
  const site = await world.site("elsewhere.localhost");
  const page = await world.browser();
  const refused = page.waitForResponse((response) => response.url().endsWith("/config"));
  await page.goto(site.url);
  expect((await refused).status()).toBe(403);
  await expect(page.locator("iframe")).toHaveCount(0);
  await page.getByRole("button", { name: "Ask for a viewing" }).click();
  await expect(page.getByRole("button", { name: "Asked" })).toBeVisible();
});

test("the agency's website works while the chat service is down", async ({ world }) => {
  const site = await world.site();
  const page = await world.browser();
  const errors: string[] = [];
  page.on("pageerror", (error) => errors.push(error.message));
  await page.route(
    (url) => url.port === new URL(world.address).port,
    (route) => route.abort("connectionrefused"),
  );
  await page.goto(`${site.url}/homes/14-harbour-street`);
  await page.getByRole("button", { name: "Ask for a viewing" }).click();
  await expect(page.getByRole("button", { name: "Asked" })).toBeVisible();

  // The script came from the browser's cache or a CDN, and only the service behind it is down.
  await page.unrouteAll();
  await page.route(/\/api\/support-widget\//, (route) => route.abort("connectionrefused"));
  await page.reload();
  await page.getByRole("button", { name: "Ask for a viewing" }).click();
  await expect(page.getByRole("button", { name: "Asked" })).toBeVisible();
  await expect(page.locator("iframe")).toHaveCount(0);
  expect(await shifts(page)).toBe(0);
  expect(errors).toEqual([]);
});

test("outside opening hours the visitor hears when the team is back and can leave a message", async ({ world }) => {
  await world.hours(closedNow());
  const site = await world.site();
  const page = await world.browser({ viewport: { width: 375, height: 700 }, hasTouch: true });
  await page.goto(site.url);
  const chat = chatOn(page);
  await chat.open();
  await expect(chat.frame.getByText(/^The team is back on \w+ at 9:00 AM\.$/)).toBeVisible();
  await expect(chat.frame.getByText("Ask a question and we will look for an answer first.")).toHaveCount(0);
  expect(await page.locator('iframe[title="Support chat"]').boundingBox(), "on a phone the chat takes the whole screen").toEqual({
    x: 0,
    y: 0,
    width: 375,
    height: 700,
  });
  await chat.frame.getByLabel("Your email").fill("visitor@example.com");
  await chat.frame.getByLabel("Your message").fill("Can I see 14 Harbour Street on Monday?");
  await chat.frame.getByRole("button", { name: "Send message" }).click();
  await expect(chat.frame.getByText("Thanks, we got your message.")).toBeVisible();
});

test("home on a phone: help search, a picture, and the earlier conversations", async ({ world }) => {
  await world.hours(ALWAYS);
  const guide = await createArticle(world.tenant, {
    title: "Booking a viewing",
    body: "<p>Pick a day and we confirm the viewing within an hour.</p>",
  });
  await setArticleStatus(world.tenant, guide.id, "PUBLISHED");
  await createArticle(world.tenant, {
    title: "Viewing fees we have not agreed yet",
    body: "<p>Internal draft about a viewing.</p>",
  });
  const site = await world.site();
  const page = await world.browser(PHONE);
  await page.goto(site.url);
  const chat = chatOn(page);
  await chat.open();
  await looksRight(page, "chat when it opens");

  await chat.frame.getByRole("button", { name: "Help", exact: true }).click();
  await chat.frame.getByLabel("Search help").fill("viewing");
  await chat.frame.getByRole("button", { name: "Search", exact: true }).click();
  await expect(chat.frame.getByRole("link", { name: /Booking a viewing/ })).toBeVisible();
  await expect(chat.frame.getByText("Viewing fees we have not agreed yet"), "drafts are never found").toHaveCount(0);
  await looksRight(page, "chat home with results");

  await chat.frame.getByRole("button", { name: "Send us a message" }).click();
  const attach = chat.frame.getByLabel("Attach an image");
  await attach.setInputFiles({ name: "contract.png", mimeType: "image/png", buffer: Buffer.from("%PDF-1.7 not a picture") });
  await chat.say("Here is the kitchen");
  await expect(
    chat.frame.getByText("The image could not be attached.", { exact: false }),
    "the content decides, not the name",
  ).toBeVisible();
  await attach.setInputFiles(PICTURE);
  await chat.frame.getByRole("button", { name: "Send message" }).click();
  await expect(chat.frame.getByRole("img", { name: "kitchen.png" })).toBeVisible();

  await page.reload();
  await chat.open();
  await chat.frame.getByRole("button", { name: "Help", exact: true }).click();
  const earlier = chat.frame
    .getByRole("region", { name: "Your conversations" })
    .or(chat.frame.locator("section", { hasText: "Your conversations" }));
  await expect(earlier.getByRole("button", { name: /Here is the kitchen/ })).toBeVisible();
  await earlier.getByRole("button", { name: /Here is the kitchen/ }).click();
  await expect(chat.frame.getByRole("img", { name: "kitchen.png" })).toBeVisible();
  await looksRight(page, "chat with a picture");
});

test("words typed before the chat's script has loaded are not lost", async ({ world }) => {
  await world.hours(ALWAYS);
  const page = await world.browser();
  await page.route("**/_next/static/**", async (route) => {
    await new Promise((done) => setTimeout(done, 3_000));
    await route.continue();
  });
  const site = await world.site();
  await page.goto(site.url);
  const chat = chatOn(page);
  await chat.open();
  await chat.say("Is the garden shared?");
  await expect(chat.frame.getByText("Is the garden shared?")).toBeVisible();
});
