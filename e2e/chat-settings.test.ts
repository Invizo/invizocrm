import { createHmac } from "node:crypto";
import { looksRight, PHONE, visit } from "./support/look";
import { ALWAYS, chatOn, expect, test } from "./support/world";

test("a manager sees a new color before saving it, and a wrong domain stops the save", async ({ world }) => {
  const manager = await world.signIn(await world.person("Mia Manager", "manager"));
  await visit(manager, `/support/websites/${world.websiteId}/widget`);
  await expect(manager.getByText("The chat has not loaded on any website yet.", { exact: false })).toBeVisible();

  const preview = manager.locator(".support-preview-frame > div");
  const accent = () =>
    preview.evaluate((element) => getComputedStyle(element).getPropertyValue("--chat-accent").trim().toLowerCase());
  const before = await accent();
  await manager.getByLabel("Accent color").first().fill("#7a1f3d");
  await expect.poll(accent).toBe("#7a1f3d");
  expect(before).not.toBe("#7a1f3d");
  await manager.getByLabel("Header title").fill("Harbour Homes desk");
  await expect(manager.getByRole("img", { name: "titled Harbour Homes desk" })).toBeVisible();

  const domains = manager.getByLabel("Allowed domains");
  await domains.fill("localhost\nhttps://not a domain");
  await domains.blur();
  const save = manager.getByRole("button", { name: "Save changes" });
  await expect(manager.getByText("These do not work:", { exact: false }).first()).toBeVisible();
  await expect(save).toBeDisabled();
  await domains.fill("localhost");
  await save.click();
  await expect(manager.getByText("Saved.", { exact: true })).toBeVisible();

  await world.hours(ALWAYS);
  const site = await world.site();
  const visitor = await world.browser();
  await visitor.goto(site.url);
  await chatOn(visitor).open();
  await expect(chatOn(visitor).frame.getByText("Harbour Homes desk").first()).toBeVisible();
  await looksRight(manager, "chat window settings");
});

test("the settings say on which address the chat loaded, and where it was refused", async ({ world }) => {
  const manager = await world.signIn(await world.person("Mia Manager", "manager"));
  const [allowed, elsewhere] = [await world.site(), await world.site("elsewhere.localhost")];
  const visitor = await world.browser();
  for (const site of [allowed, elsewhere]) {
    const answer = visitor.waitForResponse((response) => response.url().endsWith("/config"));
    await visitor.goto(site.url);
    await answer;
  }
  await visit(manager, `/support/websites/${world.websiteId}/widget`);
  await expect(manager.getByText(`The chat last loaded on ${allowed.url}:`, { exact: false })).toBeVisible();
  await expect(manager.getByText(`The chat was refused on ${elsewhere.url}:`, { exact: false })).toBeVisible();

  const phone = await world.signIn(await world.person("Mo Manager", "manager"), PHONE);
  await visit(phone, `/support/websites/${world.websiteId}/widget`);
  await expect(phone.getByRole("heading", { name: "Chat window" }).first()).toBeVisible();
  await looksRight(phone, "chat window settings on a phone");
});

test("only visitors signed by the agency's server are accepted as somebody", async ({ world }) => {
  await world.hours(ALWAYS);
  const manager = await world.signIn(await world.person("Mia Manager", "manager"));
  await visit(manager, `/support/websites/${world.websiteId}/widget`);
  await manager.getByRole("button", { name: "Create secret" }).click();
  await expect(manager.getByText("Copy this secret now.", { exact: false })).toBeVisible();
  const secret = (await manager.getByLabel("Identity secret").innerText()).trim();
  await manager.getByLabel("Only accept visitors signed by my server").check();
  await manager.getByRole("button", { name: "Save changes" }).click();
  await expect(manager.getByText("Saved.", { exact: true })).toBeVisible();
  await manager.reload();
  await expect(manager.getByText(secret), "the secret is shown once").toHaveCount(0);

  const site = await world.site();
  const signature = createHmac("sha256", secret).update("u_1042").digest("hex");
  const chatAs = async (signed: string, question: string) => {
    const page = await world.browser();
    await page.goto(site.url);
    await page.evaluate(
      ([value]) => {
        const call = (window as unknown as { InvizoSupport: (...args: unknown[]) => void }).InvizoSupport;
        call("identify", { userId: "u_1042", email: "ada@example.com", name: "Ada Lovell", signature: value });
      },
      [signed],
    );
    const chat = chatOn(page);
    await chat.open();
    await chat.say(question);
    await expect(chat.frame.getByText(question)).toBeVisible();
  };
  await chatAs(signature, "Signed by the server");
  await chatAs("0".repeat(64), "Made up by somebody");
  await expect
    .poll(() => world.requesters())
    .toEqual([
      ["Made up by somebody", null, null],
      ["Signed by the server", "Ada Lovell", "ada@example.com"],
    ]);
});
