import { sendChatMessage } from "@/lib/support/chat";
import { appendMessage } from "@/lib/support/tickets";
import { looksRight, PHONE, visit } from "./support/look";
import { expect, test } from "./support/world";

test("AI and translation stay off until the workspace agrees, and only an administrator can agree", async ({ world }) => {
  const agent = await world.signIn(await world.person("Sam Agent", "agent"));
  const refused = [
    await agent.request.put("/api/support/ai-consent", { data: { allowed: true } }),
    await agent.request.post("/api/support/ai-providers", {
      data: { kind: "anthropic", model: "stand-in", apiKey: "sk-test-1234567890" },
    }),
  ];
  expect(refused.map((answer) => answer.status())).toEqual([403, 403]);

  const { ticketId } = await sendChatMessage(world.tenant, "visitor-one", { message: "Hallo, ist die Wohnung noch frei?" });
  await visit(agent, `/support/inbox?ticket=${ticketId}`);
  for (const use of ["draft", "summary", "translate"])
    expect(
      (
        await agent.request.post(`/api/support/tickets/${ticketId}/${use}`, {
          data: { websiteId: world.websiteId, text: "Hello", messageIds: [] },
        })
      ).ok(),
      use,
    ).toBe(false);
  await expect(agent.locator("#ticket-message")).toBeVisible();
  await expect(agent.getByRole("button", { name: "Draft reply" }), "what is off is not offered").toHaveCount(0);

  const boss = await world.signIn(await world.person("Dana Admin", "admin"));
  await visit(boss, "/settings/support");
  await expect(boss.getByText("Nothing is sent", { exact: true })).toBeVisible();
  await expect(boss.getByLabel("Translate conversations")).toBeDisabled();
  await looksRight(boss, "the support settings");
});

test("an address inside the own network is refused for outgoing events", async ({ world }) => {
  const boss = await world.signIn(await world.person("Dana Admin", "admin"), PHONE);
  await visit(boss, "/developers/api");
  await boss.getByRole("button", { name: "Add webhook" }).click();
  const form = boss.getByRole("dialog", { name: "Add webhook" });
  await form.getByLabel("Leads added").check();
  await form.getByLabel("Name").fill("Our own system");
  for (const address of [
    "https://127.0.0.1/hook",
    "https://10.0.0.5/hook",
    "https://169.254.169.254/latest",
    "https://localhost/hook",
  ]) {
    await form.getByLabel(/^Address/).fill(address);
    await form.getByRole("button", { name: "Add webhook" }).click();
    await expect(form.getByRole("alert"), address).toBeVisible();
    await expect(form.getByLabel(/^Address/)).toHaveAttribute("aria-invalid", "true");
  }
  await looksRight(boss, "the form for a webhook on a phone");
  await visit(boss, "/developers/api");
  await expect(boss.getByText("No webhooks yet.", { exact: false })).toBeVisible();
});

test("results show conversations of the chat window, and the old analytics address leads there", async ({ world }) => {
  const mona = await world.person("Mona Manager", "manager");
  const page = await world.signIn(mona);
  await visit(page, "/support/analytics");
  await expect(page.getByRole("heading", { name: "Results", level: 1 })).toBeVisible();
  await looksRight(page, "results without enquiries");
  for (const visitor of ["one", "two", "three"]) {
    const { ticketId } = await sendChatMessage(world.tenant, `visitor-${visitor}`, { message: "Are pets allowed?" });
    if (visitor !== "three")
      await appendMessage(world.tenant, ticketId, { authorType: "AGENT", authorUserId: mona.id, body: "Yes, from March." });
  }
  await visit(page, "/results");
  await expect(page.getByRole("button", { name: /3 enquiries/ }).first()).toBeVisible();
  await looksRight(page, "results");
  const phone = await world.signIn(mona, PHONE);
  await visit(phone, "/results");
  await expect(phone.getByRole("button", { name: /3 enquiries/ }).first()).toBeVisible();
  await looksRight(phone, "results on a phone");
});
