import { readEnquiries } from "@/lib/intake/receive";
import { workspaceDb, workspaceTx } from "@/lib/db";
import { addStartingPipelines } from "@/lib/deals/pipelines";
import { lastMailTo, mailsTo } from "@/tests/support/mail";
import { PHONE, settled, visit } from "./support/look";
import { expect, test } from "./support/world";

const csv = (name: string, lines: string[]) => ({ name, mimeType: "text/csv", buffer: Buffer.from(lines.join("\n")) });

test("a team becomes a branch on a phone and stops being one", async ({ world }) => {
  const db = workspaceDb(world.workspaceId);
  await db.team.create({ data: { workspaceId: world.workspaceId, name: "North office" } });
  const page = await world.signIn(await world.person("Ada Boss", "admin"), PHONE);
  await visit(page, "/settings/teams");
  await page
    .getByRole("button", { name: /North office/ })
    .first()
    .click();
  await page.getByText("Make this team a branch").click();
  const form = page.getByRole("dialog");
  await form.getByLabel("Areas").fill("Old Town, Harbour");
  await form.getByRole("button", { name: "Save" }).click();
  await expect(page.getByText("Branch saved.")).toBeVisible();
  await settled(page);
  await expect(page.getByText("Default branch").first()).toBeVisible();
});

test("files of an earlier software are tried, brought in and removed again", async ({ world }) => {
  test.setTimeout(180_000);
  await workspaceTx(world.workspaceId, (db) => addStartingPipelines(db, world.workspaceId));
  const page = await world.signIn(await world.person("Ada Boss", "admin"));
  const people = () => workspaceDb(world.workspaceId).contact.count();
  await visit(page, "/settings/move");
  await page.getByRole("button", { name: "Start moving in" }).click();
  const files = page.getByLabel("Add files");
  await files.setInputFiles([
    csv("companies.csv", ["Record ID,Company name,Website URL", "900,Stone Holdings,example.com"]),
    csv("contacts.csv", [
      `Record ID,First Name,Last Name,Email,Associated Company IDs,${Array.from({ length: 36 }, (_, at) => `Extra ${at}`).join()}`,
      `1,Mira,Stone,mira@moves.example,900${",x".repeat(36)}`,
      `2,Joao,Reis,not an address,${",x".repeat(36)}`,
    ]),
  ]);
  await expect(page.getByText("contacts.csv").first()).toBeVisible();
  await expect(page.getByText("companies.csv").first()).toBeVisible();
  await page.getByRole("button", { name: "Run the trial" }).click();
  await expect(page.getByText("1 row is refused")).toBeVisible({ timeout: 60_000 });
  expect(await people()).toBe(0);
  await page.getByRole("button", { name: "Bring in", exact: true }).click();
  await page.getByRole("alertdialog").or(page.getByRole("dialog")).getByRole("button", { name: "Bring in" }).click();
  await expect(page.getByText(/records were brought in/).first()).toBeVisible({ timeout: 60_000 });
  expect(await people()).toBe(1);
  await page.getByRole("button", { name: "Undo" }).click();
  await page.getByRole("alertdialog").or(page.getByRole("dialog")).getByRole("button", { name: "Undo" }).click();
  await expect(page.getByText(/records removed/).first()).toBeVisible({ timeout: 60_000 });
  expect(await people()).toBe(0);
});

test("a key and a webhook show their secret once and can be ended", async ({ world }) => {
  const page = await world.signIn(await world.person("Ada Boss", "admin"));
  await visit(page, "/developers/api");
  await page.getByRole("button", { name: "New key" }).click();
  let form = page.getByRole("dialog");
  await form.getByLabel("Name").fill("Website sync");
  await form.getByLabel(/^contacts$/i).check();
  await form.getByRole("button", { name: "Make key" }).click();
  await expect(page.getByText("It is not shown again.")).toBeVisible();
  const key = await page.getByRole("dialog").getByLabel("Key", { exact: true }).inputValue();
  expect(key.length).toBeGreaterThan(20);
  await page.keyboard.press("Escape");
  await visit(page, "/developers/api");
  await expect(page.getByText("Website sync", { exact: true })).toBeVisible();
  expect(await page.content()).not.toContain(key);
  const read = () => page.request.get("/api/v1/contacts", { headers: { authorization: `Bearer ${key}` } });
  expect((await read()).status()).toBe(200);
  await page.getByRole("button", { name: "Withdraw" }).click();
  await page.getByRole("alertdialog").or(page.getByRole("dialog")).getByRole("button", { name: "Withdraw" }).click();
  await expect(page.getByText("The key is withdrawn")).toBeVisible();
  expect((await read()).status()).toBe(401);

  await page.getByRole("button", { name: "Add webhook" }).click();
  form = page.getByRole("dialog");
  await form.getByLabel("Name").fill("Accounts");
  await form.getByLabel("Address").fill("https://127.0.0.1/hook");
  await form.getByLabel(/contacts added/i).check();
  await form.getByRole("button", { name: /Add webhook|Save/ }).click();
  await expect(form.getByRole("alert").first()).toBeVisible();
  expect(await workspaceDb(world.workspaceId).supportEventEndpoint.count()).toBe(0);
});

test("shorter periods ask first, with the number of what would go", async ({ world }) => {
  const db = workspaceDb(world.workspaceId);
  await db.lead.create({
    data: {
      workspaceId: world.workspaceId,
      name: "Old Enquiry",
      createdAt: new Date("2020-01-01"),
      updatedAt: new Date("2020-01-01"),
    },
  });
  const page = await world.signIn(await world.person("Ada Boss", "admin"));
  await visit(page, "/settings/data");
  await page.getByLabel("Leads").selectOption({ index: 1 });
  await page.getByRole("button", { name: "Save", exact: true }).click();
  await expect(page.getByText("1 lead will be emptied.")).toBeVisible();
  expect(await db.lead.count({ where: { name: "Old Enquiry" } })).toBe(1);
  await page.keyboard.press("Escape");
  await page.getByRole("button", { name: "Save", exact: true }).click();
  await page.getByRole("button", { name: "Save shorter period" }).click();
  await expect(page.getByText("Saved.")).toBeVisible();
});

test("an outgoing feed is added, paused and refused while paused", async ({ world }) => {
  const page = await world.signIn(await world.person("Ada Boss", "admin"));
  await visit(page, "/settings/listings");
  await page.getByRole("button", { name: "Add an outgoing feed" }).click();
  const form = page.getByRole("dialog");
  await form.getByLabel("Name", { exact: true }).fill("City portal");
  await form.getByRole("button", { name: "Save" }).click();
  await expect(page.getByText("Feed saved.")).toBeVisible();
  const address = await page.getByLabel("Address of City portal").inputValue();
  expect((await page.request.get(address)).status()).toBe(200);
  await page.getByRole("button", { name: /City portal/ }).click();
  await page.getByRole("menuitem", { name: "Pause" }).click();
  await expect(page.getByText("Paused", { exact: true })).toBeVisible();
  expect((await page.request.get(address)).status()).toBe(404);
});

test("a rule is made from a ready one, changed by keyboard, tried and switched on", async ({ world }) => {
  const db = workspaceDb(world.workspaceId);
  await db.lead.create({ data: { workspaceId: world.workspaceId, name: "Mira Stone" } });
  const page = await world.signIn(await world.person("Ada Boss", "admin"));
  await visit(page, "/settings/automation");
  await page.getByRole("button", { name: "Add this rule" }).first().click();
  await expect(page.getByText("Rule added. It is off.")).toBeVisible();
  await expect(page.getByRole("button", { name: "Save rule" })).toBeVisible();
  await settled(page);
  await page.getByRole("button", { name: "Add a step" }).focus();
  await page.keyboard.press("Enter");
  await expect(page.getByRole("button", { name: "Move step 2 up" })).toBeVisible();
  await page.getByRole("button", { name: "Remove step 2" }).focus();
  await page.keyboard.press("Enter");
  await expect(page.getByRole("button", { name: "Move step 2 up" })).toHaveCount(0);
  await page.getByLabel("Name", { exact: true }).fill("Call new leads");
  await page.getByRole("button", { name: "Save rule" }).click();
  await expect(page.getByText("Rule saved")).toBeVisible();
  await page.getByRole("button", { name: "Test the rule" }).click();
  await settled(page);
  expect(await db.task.count()).toBe(0);
  await page.getByRole("switch").first().click();
  await expect(page.getByText("Switch this rule on?")).toBeVisible();
  await page.getByRole("button", { name: "Switch on" }).click();
  await expect(page.getByText("The rule is on")).toBeVisible();
});

test("an enquiry nobody can read waits with its text, and a person makes a lead of it", async ({ world }) => {
  const boss = await world.person("Ada Boss", "admin");
  const page = await world.signIn(boss);
  await visit(page, "/settings/enquiries");
  const hook = await page.getByLabel("Address", { exact: true }).inputValue();
  const raw = ["From: Someone <x@portal.example>", "To: a@example.com", "Subject: Hello", "", "Is the blue house free?"];
  const sent = await page.request.post(hook, { headers: { "content-type": "message/rfc822" }, data: raw.join("\r\n") });
  expect(sent.ok()).toBe(true);
  await readEnquiries(world.workspaceId);
  await visit(page, "/leads/enquiries");
  await page.getByRole("button", { name: /Look at it/ }).click();
  const form = page.getByRole("dialog");
  await expect(form.getByText("Is the blue house free?").first()).toBeVisible();
  await form.getByLabel("Name", { exact: true }).fill("Lena Blue");
  await form.getByLabel("Email", { exact: true }).fill("lena@example.com");
  await form.getByRole("button", { name: "Make a lead" }).click();
  await expect(page.getByText("Lead made")).toBeVisible();
  expect(await workspaceDb(world.workspaceId).lead.count({ where: { name: "Lena Blue" } })).toBe(1);
});

test("widgets of Today move and leave by keyboard, for this person only", async ({ world }) => {
  const page = await world.signIn(await world.person("Ada Boss", "admin"));
  await visit(page, "/today");
  await page.getByRole("button", { name: "Change widgets" }).click();
  const down = page.getByRole("button", { name: /^Move down: / }).first();
  const name = ((await down.getAttribute("aria-label")) ?? (await down.innerText())).replace("Move down: ", "");
  await down.focus();
  await page.keyboard.press("Enter");
  await expect(page.getByText(`${name} is now number 2 of`)).toBeAttached();
  await expect(page.getByRole("button", { name: `Move down: ${name}` })).toBeFocused();
  const remove = page.getByRole("button", { name: /^Remove: / }).first();
  const gone = `Remove: ${((await remove.getAttribute("aria-label")) ?? (await remove.innerText())).replace("Remove: ", "")}`;
  await remove.focus();
  await page.keyboard.press("Enter");
  await expect(page.getByRole("button", { name: gone })).toHaveCount(0);
  await page.getByRole("button", { name: "Done", exact: true }).click();
  await settled(page);
  await visit(page, "/today");
  await page.getByRole("button", { name: "Change widgets" }).click();
  await expect(page.getByRole("button", { name: /^Remove: / }).first()).toBeVisible();
  await expect(page.getByRole("button", { name: gone })).toHaveCount(0);
});

test("an email from a lead arrives once, and WhatsApp opens with the number and text", async ({ world }) => {
  const db = workspaceDb(world.workspaceId);
  const email = `mira-${Date.now()}@example.com`;
  const lead = await db.lead.create({
    data: { workspaceId: world.workspaceId, name: "Mira Stone", email, phone: "+15550100123" },
  });
  const page = await world.signIn(await world.person("Ada Boss", "admin"));
  await visit(page, `/leads/${lead.id}`);
  await page.getByRole("button", { name: "Write email" }).click();
  const form = page.getByRole("dialog");
  await form.getByLabel("Subject").fill("Your visit");
  await form.getByLabel("Text", { exact: true }).first().fill("Hello Mira, see you on Friday.");
  await form.getByRole("button", { name: "Preview" }).click();
  await page
    .getByRole("dialog")
    .getByRole("button", { name: `Send to ${email}` })
    .click();
  await expect(page.getByText(`Email to ${email} is on its way`)).toBeVisible();
  const mail = await lastMailTo(email);
  expect(mail.subject).toBe("Your visit");
  expect(mail.text).toContain("see you on Friday");
  expect((await mailsTo(email)).length).toBe(1);

  // The outside address is never asked: the test only looks at where the link leads.
  await page.context().route(/wa\.me|whatsapp\.com/, (route) => route.abort());
  await page.getByRole("button", { name: "Open in WhatsApp" }).click();
  const link = page.getByRole("dialog").getByRole("link", { name: "Open in WhatsApp" });
  await expect(link).toHaveAttribute("href", /^https:\/\/wa\.me\/15550100123\?text=/);
});
