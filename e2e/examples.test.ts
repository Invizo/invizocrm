import { looksRight, PHONE, visit } from "./support/look";
import { expect, test } from "./support/world";

test("an admin fills an empty workspace with examples and takes them out again", async ({ world }) => {
  const dana = await world.person("Dana Admin", "admin");
  const boss = await world.signIn(dana, { viewport: { width: 1280, height: 900 } });
  await visit(boss, "/today");
  await expect(boss.getByText("Welcome. This page fills itself as soon as people write to you.")).toBeVisible();
  await looksRight(boss, "Today in an empty workspace");
  if (process.env.SHOTS) await boss.screenshot({ path: `${process.env.SHOTS}/examples-today.png` });
  const phone = await world.signIn(dana, { ...PHONE, colorScheme: "dark" });
  await visit(phone, "/today");
  await looksRight(phone, "Today in an empty workspace, phone, dark");
  if (process.env.SHOTS) await phone.screenshot({ path: `${process.env.SHOTS}/examples-today-phone.png` });

  await boss.getByRole("link", { name: "Add example records" }).click();
  await boss.getByRole("button", { name: "Add example records" }).click();
  await expect(boss.getByRole("button", { name: "Remove example records" })).toBeVisible();
  await looksRight(boss, "the workspace settings with examples");
  await visit(boss, "/properties");
  await expect(boss.getByRole("link", { name: /\(example\)$/ })).toHaveCount(4);

  // A record of their own stays when the examples go.
  await visit(boss, "/contacts");
  await boss.getByRole("button", { name: "Add contact" }).click();
  const form = boss.getByRole("dialog");
  await form.getByLabel("Name", { exact: true }).fill("Rosa Keeper");
  await form
    .getByRole("button", { name: /^(Add|Save)/ })
    .last()
    .click();
  await expect(form).toBeHidden();

  await visit(boss, "/settings/workspace");
  await boss.getByRole("button", { name: "Remove example records" }).click();
  await boss
    .getByRole("alertdialog")
    .or(boss.getByRole("dialog"))
    .getByRole("button", { name: "Remove example records" })
    .click();
  await expect(boss.getByRole("button", { name: "Add example records" })).toBeVisible();
  await visit(boss, "/properties");
  await expect(boss.getByRole("link", { name: /\(example\)$/ })).toHaveCount(0);
  await visit(boss, "/contacts");
  await expect(boss.getByRole("link", { name: "Rosa Keeper" })).toBeVisible();
  await expect(boss.getByRole("link", { name: /\(example\)$/ })).toHaveCount(0);
});
