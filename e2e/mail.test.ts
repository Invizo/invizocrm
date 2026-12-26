import { mkdirSync } from "node:fs";
import { systemDb, workspaceDb } from "@/lib/db";
import { encrypt } from "@/lib/security/encrypt";
import { looksRight, PHONE, visit } from "./support/look";
import { expect, test, type World } from "./support/world";

const SHOTS = process.env.SHOTS;
if (SHOTS) mkdirSync(SHOTS, { recursive: true });
const ago = (hours: number) => new Date(Date.now() - hours * 3_600_000);

/** A mailbox as the reading leaves it behind. The mail server itself is tried in lib/mailbox/mailbox.test.ts. */
async function mailbox(world: World, userId: string, contact: string) {
  const { workspaceId } = world;
  const address = "ada@harbour.example";
  const account = await systemDb().outsideAccount.create({
    data: { workspaceId, userId, provider: "imap", address, access: encrypt("{}", "e2e"), mail: true },
  });
  const box = await systemDb().mailbox.create({
    data: {
      ...{ workspaceId, accountId: account.id, ownerId: userId, address, name: "Ada at Harbour" },
      ...{ startOn: ago(720), checkedAt: ago(0.05), firstSyncAt: ago(700), signature: "Ada Boss\nHarbour Homes" },
    },
  });
  const base = { workspaceId, mailboxId: box.id, people: [`contact:${contact}`] };
  const guest = { fromName: "Gwen Guest", fromAddress: "gwen@example.com", toAddresses: [address], incoming: true };
  await systemDb().mailMessage.createMany({
    data: [
      {
        ...{ ...base, ...guest, outsideId: "1", messageId: "m1", threadKey: "t1", subject: "The garden flat", sentAt: ago(26) },
        ...{
          snippet: "Is the lemon tree part of it?",
          text: "Is the lemon tree part of it?",
          html: "<p>Is the lemon tree part of it?</p>",
        },
      },
      {
        ...{
          ...base,
          outsideId: "2",
          messageId: "m2",
          threadKey: "t1",
          subject: "Re: The garden flat",
          sentAt: ago(25),
          incoming: false,
        },
        ...{ fromName: "Ada Boss", fromAddress: address, toAddresses: ["gwen@example.com"] },
        ...{ snippet: "Yes, the tree stays.", text: "Yes, the tree stays." },
      },
      {
        ...{
          ...base,
          ...guest,
          outsideId: "3",
          messageId: "m3",
          threadKey: "t1",
          subject: "Re: The garden flat",
          sentAt: ago(2),
          seen: false,
        },
        ...{ snippet: "Then I would like to see it on Friday.", text: "Then I would like to see it on Friday." },
        html:
          "<p>Then I would like to see it <b>on Friday</b>.</p><script>parent.document.title = 'taken over'</script>" +
          '<img src="https://track.example/p.gif?id=7" onerror="parent.document.title=1"><p><a href="https://example.com">My flat now</a></p>',
      },
      {
        ...{
          ...base,
          people: [],
          outsideId: "4",
          messageId: "m4",
          threadKey: "t2",
          subject: "Dinner on Sunday",
          sentAt: ago(30),
        },
        ...{ fromName: "Fred Friend", fromAddress: "fred@example.com", toAddresses: [address], incoming: true, snippet: "" },
      },
    ],
  });
  return box;
}

test("a person reads, answers and hides mail in the CRM", async ({ world }) => {
  test.setTimeout(240_000);
  const ada = await world.person("Ada Boss", "admin");
  const bob = await world.person("Bob Colleague", "admin");
  const db = workspaceDb(world.workspaceId);
  const contact = await db.contact.create({
    data: { workspaceId: world.workspaceId, name: "Gwen Guest", emails: ["gwen@example.com"] },
  });
  const page = await world.signIn(ada);

  await visit(page, "/mail");
  await expect(page.getByText("No mailbox is connected")).toBeVisible();
  await looksRight(page, "mail without a mailbox");
  await mailbox(world, ada.id, contact.id);

  await visit(page, "/settings/mailboxes");
  await expect(page.getByText("Ada at Harbour").first()).toBeVisible();
  await looksRight(page, "mailboxes");
  if (SHOTS) await page.screenshot({ path: `${SHOTS}/settings.png`, fullPage: true });

  await visit(page, "/mail");
  await page
    .getByRole("button", { name: /Gwen Guest/ })
    .first()
    .click();
  const letter = page.frameLocator('iframe[title="Email from Gwen Guest"]').last();
  await expect(letter.getByText("on Friday")).toBeVisible();
  await expect(page.getByText(/1 picture from the internet is not loaded/)).toBeVisible();
  expect(await page.title()).not.toContain("taken over");
  await looksRight(page, "conversation");
  if (SHOTS) await page.screenshot({ path: `${SHOTS}/conversation.png`, fullPage: true });

  await page.getByRole("button", { name: "Reply", exact: true }).click();
  const text = page.getByLabel("Message", { exact: true });
  await expect(text).toHaveValue(/Harbour Homes/);
  await text.fill("Friday at ten?");
  await expect(page.getByText("Saved as a draft")).toBeVisible();
  await looksRight(page, "writing");
  if (SHOTS) await page.screenshot({ path: `${SHOTS}/writing.png`, fullPage: true });
  await page.getByRole("button", { name: "Send", exact: true }).click();
  await page.getByRole("button", { name: "Undo" }).click();
  await expect(text).toHaveValue("Friday at ten?");
  expect(await db.outboxMessage.count({ where: { status: "SENT" } })).toBe(0);
  await page.getByRole("button", { name: "Delete draft" }).click();
  await page.getByRole("dialog").getByRole("button", { name: "Delete draft" }).click();

  // A colleague sees what is on the contact, until it is made private.
  const colleague = await world.signIn(bob);
  await visit(colleague, `/contacts/${contact.id}`);
  await expect(colleague.getByText("Then I would like to see it on Friday.")).toBeVisible();
  await db.mailMessage.updateMany({ data: { isPrivate: true } });
  await visit(colleague, `/contacts/${contact.id}`);
  await expect(colleague.getByRole("heading", { name: "Gwen Guest" })).toBeVisible();
  await expect(colleague.getByText("Then I would like to see it on Friday.")).toBeHidden();
  await db.mailMessage.updateMany({ data: { isPrivate: false } });

  for (const colorScheme of ["light", "dark"] as const) {
    const small = await world.signIn(ada, { ...PHONE, colorScheme });
    for (const [name, path] of [
      ["list", "/mail"],
      ["settings", "/settings/mailboxes"],
    ] as const) {
      await visit(small, path);
      await expect(small.getByText(name === "list" ? "Dinner on Sunday" : "Ada at Harbour").first()).toBeVisible();
      await looksRight(small, `${name}, phone ${colorScheme}`);
      if (SHOTS) await small.screenshot({ path: `${SHOTS}/${name}-${colorScheme}.png`, fullPage: true });
    }
    await visit(small, "/mail");
    await small
      .getByRole("button", { name: /Gwen Guest/ })
      .first()
      .click();
    await expect(small.getByRole("button", { name: "Reply", exact: true })).toBeVisible();
    await expect(small.frameLocator(".post-frame").last().getByText("on Friday")).toBeVisible();
    await looksRight(small, `conversation, phone ${colorScheme}`);
    await small.locator(".post-frame").last().scrollIntoViewIfNeeded();
    if (SHOTS) await small.waitForTimeout(1500);
    if (SHOTS) await small.screenshot({ path: `${SHOTS}/open-${colorScheme}.png` });
  }
});
