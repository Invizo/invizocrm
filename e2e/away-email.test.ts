import { workspaceDb } from "@/lib/db";
import { closeQueue, jobQueue } from "@/lib/queue/jobs";
import { linkIn, mailsTo } from "@/tests/support/mail";
import { visit } from "./support/look";
import { ALWAYS, chatOn, expect, test } from "./support/world";

test.afterAll(closeQueue);

test("three replies after the visitor left become one email that opens the same conversation", async ({ world }) => {
  await world.hours(ALWAYS);
  const site = await world.site();
  const address = `priya-${Date.now()}@example.com`;
  const visitor = await world.browser();
  await visitor.goto(site.url);
  const chat = chatOn(visitor);
  await chat.open();
  await chat.say("Can I see it on Saturday?");
  await chat.frame.getByLabel("Name").fill("Priya Raman");
  await chat.frame.getByLabel("Your email").fill(address);
  await chat.frame.getByRole("button", { name: "Send details" }).click();
  await expect(chat.frame.getByRole("button", { name: "Send details" })).toHaveCount(0);
  await visitor.context().close();

  const ticket = await workspaceDb(world.workspaceId).supportTicket.findFirstOrThrow({
    where: { requesterEmail: address },
    select: { id: true },
  });
  const ana = await world.signIn(await world.person("Ana Agent", "agent"));
  await visit(ana, `/support/inbox?ticket=${ticket.id}`);
  const thread = ana.getByRole("region", { name: "Conversation", exact: true });
  const replies = ["Yes, Saturday works.", "Would 11:00 suit you?", "I will wait at the entrance."];
  for (const reply of replies) {
    await ana.locator("#ticket-message").fill(reply);
    await thread.getByRole("button", { name: "Send reply" }).click();
    await expect(thread.getByRole("paragraph").filter({ hasText: reply })).toBeVisible();
    await expect(ana.locator("#ticket-message")).toHaveValue("");
  }

  // The two minutes the email waits are skipped, everything else is the real way. The alert for the team about the new
  // conversation waits a few seconds in the same queue and is no part of this.
  const waiting = (await jobQueue().getDelayed()).filter(
    (job) => job.name === "support.away-email" && job.data.ticketId === ticket.id,
  );
  expect(waiting).toHaveLength(1);
  await waiting[0].promote();
  await expect.poll(async () => (await mailsTo(address)).length, { timeout: 20_000 }).toBe(1);
  const [mail] = await mailsTo(address);
  for (const reply of replies) expect(mail.text).toContain(reply);

  const elsewhere = await world.browser();
  await elsewhere.goto(linkIn(mail));
  await expect(elsewhere.getByText("Can I see it on Saturday?")).toBeVisible();
  await expect(elsewhere.getByText("I will wait at the entrance.")).toBeVisible();
  await visit(ana, ana.url());
  await expect(ana.getByText(address, { exact: false }).first()).toBeVisible();
});
