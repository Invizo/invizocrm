import { createArticle, createCollection, setArticleStatus } from "@/lib/support/help";
import { workspaceDb } from "@/lib/db";
import { looksRight, PHONE, visit } from "./support/look";
import { expect, test, type World } from "./support/world";

async function publicPath(world: World) {
  const site = await workspaceDb(world.workspaceId).website.findUniqueOrThrow({
    where: { id: world.websiteId },
    select: { slug: true, workspace: { select: { slug: true } } },
  });
  return `/help/${site.workspace.slug}/${site.slug}`;
}

test("an article is written, kept back as a draft, published and rated", async ({ world }) => {
  const manager = await world.person("Lee Lead", "manager");
  const page = await world.signIn(manager);
  const home = await publicPath(world);
  const reader = await world.browser();
  const article = `${home}/articles/what-to-bring-to-a-viewing`;

  await visit(page, `/support/websites/${world.websiteId}/help/new`);
  await page.getByLabel("Title", { exact: true }).fill("What to bring to a viewing");
  const body = page.frameLocator('iframe[title="Article body"]').locator("body");
  await body.click();
  await body.pressSequentially("Bring a photo ID.");
  await expect(page.locator(".support-article").getByText("Bring a photo ID.")).toBeVisible();

  let question = "";
  page.once("dialog", (dialog) => {
    question = dialog.message();
    void dialog.dismiss();
  });
  await page.getByRole("link", { name: "All articles" }).click();
  expect(question, "leaving with unsaved words asks first").toMatch(/unsaved|not saved/i);
  await expect(page.getByLabel("Title", { exact: true })).toHaveValue("What to bring to a viewing");

  await page.getByRole("button", { name: "Save", exact: true }).click();
  await expect(page.getByText("Draft. Only your team can see it.")).toBeVisible();
  expect((await reader.goto(article))?.status(), "a draft has no public page").toBe(404);
  await looksRight(page, "article editor");

  await page.getByRole("button", { name: "Publish", exact: true }).click();
  await expect(page.getByRole("link", { name: "View on the public site" })).toHaveAttribute("href", new RegExp(`${article}$`));
  expect((await reader.goto(article))?.status()).toBe(200);
  await expect(reader.getByRole("heading", { name: "What to bring to a viewing", level: 1 })).toBeVisible();
  await looksRight(reader, "public article");
  await reader.getByRole("button", { name: "Yes", exact: true }).click();
  await expect(reader.getByText(/^Thank you\./)).toBeVisible();

  await visit(page, page.url());
  await expect(page.getByText("100% found it helpful (1 vote).", { exact: false })).toBeVisible();
  await page.getByRole("button", { name: "Unpublish" }).click();
  await expect(page.getByText("Draft. Only your team can see it.", { exact: false })).toBeVisible();
  expect((await reader.goto(article))?.status()).toBe(404);
});

test("the public pages work without JavaScript, and nothing written in an article can run", async ({ world }) => {
  const collection = await createCollection(world.tenant, { title: "Buying" });
  const body = [
    "First **ask your bank**.",
    "<script>document.title='owned'</script><img src=x onerror=\"document.title='owned'\">",
    "[A link](javascript:document.title='owned') and [the bank](https://bank.example/start).",
  ].join("\n\n");
  const article = await createArticle(world.tenant, { title: "How to pay a deposit", body, collectionId: collection.id });
  const draft = await createArticle(world.tenant, {
    title: "Deposit rules we are still checking",
    body: "Not yet.",
    collectionId: collection.id,
  });
  await setArticleStatus(world.tenant, article.id, "PUBLISHED");
  const home = await publicPath(world);

  const plain = await world.browser({ javaScriptEnabled: false });
  await plain.goto(home);
  await expect(plain.getByText("Deposit rules we are still checking")).toHaveCount(0);
  await plain.getByRole("searchbox").fill("deposit");
  await plain.getByRole("button", { name: "Search", exact: true }).click();
  await expect(plain.getByText("1 article about “deposit”")).toBeVisible();
  await plain.getByRole("link", { name: /How to pay a deposit/ }).click();
  await expect(plain.getByRole("heading", { name: "How to pay a deposit", level: 1 })).toBeVisible();
  await expect(plain.locator("strong", { hasText: "ask your bank" })).toBeVisible();
  await expect(plain.getByRole("link", { name: "the bank" })).toHaveAttribute("href", "https://bank.example/start");

  const reader = await world.browser(PHONE);
  await reader.goto(home);
  await looksRight(reader, "public help home on a phone");
  await reader.goto(`${home}/articles/${article.slug}`);
  await expect(reader.locator("main script, main img, main a[href^='javascript']")).toHaveCount(0);
  expect(await reader.title()).not.toContain("owned");
  await looksRight(reader, "public article on a phone");
  expect((await reader.goto(`${home}/articles/${draft.slug}`))?.status()).toBe(404);
});

test("a search that finds nothing becomes an article to write", async ({ world }) => {
  const manager = await world.person("Lee Lead", "manager");
  const reader = await world.browser();
  await reader.goto(await publicPath(world));
  await reader.getByRole("searchbox").fill("swimming pool");
  await reader.getByRole("button", { name: "Search", exact: true }).click();
  await expect(reader.getByText("No article matches “swimming pool”")).toBeVisible();

  const page = await world.signIn(manager, PHONE);
  await visit(page, `/support/websites/${world.websiteId}/help`);
  await looksRight(page, "help center without articles on a phone");
  await page.getByRole("tab").nth(1).click();
  await expect(page.getByText("swimming pool")).toBeVisible();
  await page.getByRole("link", { name: /Draft article for swimming pool/ }).click();
  await expect(page.getByLabel("Title", { exact: true })).toHaveValue(/swimming pool/i);
  await looksRight(page, "article editor on a phone");
});
