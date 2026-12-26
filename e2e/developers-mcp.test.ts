import { mkdirSync } from "node:fs";
import { Client, StreamableHTTPClientTransport } from "@modelcontextprotocol/client";
import type { Page } from "@playwright/test";
import { makeRole } from "@/tests/support/people";
import { fingerSized, looksRight, PHONE, settled, visit } from "./support/look";
import { expect, test } from "./support/world";

const SHOTS = process.env.SHOTS;
if (SHOTS) mkdirSync(SHOTS, { recursive: true });

const dark = (page: Page) => page.evaluate(() => (document.documentElement.dataset.theme = "dark"));
const developers = (page: Page) => page.locator(".shell-sidebar").getByRole("link", { name: "MCP" });

test("an admin allows AI apps, a person connects one with a key and sees what it called, and an admin ends it", async ({
  world,
}) => {
  test.setTimeout(300_000);
  const site = world.address.replace(/\/$/, "");
  const role = await makeRole(world.workspaceId, "Agent");
  const boss = await world.person("Ada Boss", "admin");
  const dan = await world.person("Dan Agent", "agent", { roleIds: [role] });
  const eve = await world.person("Eve Viewer", "agent");

  // Off: a person reads that it is off and who can allow it. The menu does not offer what they cannot use.
  const agent = await world.signIn(dan);
  await visit(agent, "/developers/mcp");
  await expect(agent.getByRole("heading", { name: "AI app access is off" })).toBeVisible();
  await expect(agent.getByText("Ada Boss can allow it on this page.")).toBeVisible();
  await expect(developers(agent)).toHaveCount(0);
  await looksRight(agent, "AI apps while access is off");
  if (SHOTS) await agent.screenshot({ path: `${SHOTS}/mcp-off-agent.png` });

  // The admin finds the page in the menu, allows access for one role and registers an app.
  const admin = await world.signIn(boss);
  await visit(admin, "/today");
  await developers(admin).click();
  await expect(admin.getByRole("heading", { name: "AI app access is off" })).toBeVisible();
  await admin.getByRole("link", { name: "Open Workspace" }).click();
  await expect(admin.getByRole("heading", { name: "Access", exact: true })).toBeVisible();
  await settled(admin);
  await expect(admin.getByText("Nobody has connected an app.")).toBeVisible();
  await expect(admin.getByText("No app is registered.")).toBeVisible();
  await admin.getByLabel("Allow AI apps to connect").check();
  await admin.getByRole("group", { name: "Who may connect an app" }).getByLabel("Agent").check();
  await looksRight(admin, "AI apps of the workspace");
  if (SHOTS) await admin.screenshot({ path: `${SHOTS}/mcp-workspace-laptop.png`, fullPage: true });
  await admin.getByRole("button", { name: "Save" }).click();
  await expect(admin.getByText("AI app access saved")).toBeVisible();

  await admin.getByRole("button", { name: "Register an app" }).click();
  const form = admin.getByRole("dialog", { name: "Register an app" });
  await form.getByLabel("Name").fill("Desk helper");
  await form.getByLabel("Return addresses").fill("http://desk-helper.example/back");
  await form.getByRole("button", { name: "Register an app" }).click();
  await expect(form.getByText("A return address needs https.")).toBeVisible();
  await form.getByLabel("Return addresses").fill("https://desk-helper.example/back");
  await form.getByLabel("Secret").selectOption({ label: "A secret, sent in the form" });
  await form.getByRole("button", { name: "Register an app" }).click();
  const details = admin.getByRole("dialog", { name: "Details for the app" });
  await expect(details.getByText("The secret is not shown again.")).toBeVisible();
  expect((await details.getByLabel("Client secret").inputValue()).length).toBeGreaterThan(20);
  await looksRight(admin, "the details of a registered app");
  if (SHOTS) await admin.screenshot({ path: `${SHOTS}/mcp-app-once.png` });
  await details.getByRole("button", { name: "Done" }).click();
  const apps = admin.locator("section", { has: admin.getByRole("heading", { name: "Registered apps" }) });
  await expect(apps.getByText("Desk helper", { exact: true })).toBeVisible();
  await expect(apps.getByText("0 open connections")).toBeVisible();
  // The secret is gone for good: the list and its answer do not carry it.
  const listed = await admin.evaluate(async () => (await fetch("/api/apps/registered")).text());
  expect(listed).not.toMatch(/secret"\s*:\s*"[A-Za-z0-9_-]{20,}/i);

  // A person without the chosen role cannot open the page, and an agent cannot open the admin's part.
  const outsider = await world.signIn(eve);
  await visit(outsider, "/developers/mcp");
  await expect(outsider.getByRole("heading", { name: "You cannot open this page" })).toBeVisible();
  await expect(developers(outsider)).toHaveCount(0);
  await visit(agent, "/developers/mcp/workspace");
  await expect(agent.getByRole("heading", { name: "You cannot open this page" })).toBeVisible();

  // The person with the role: address, steps, no connections yet. Then a key, shown once.
  await visit(agent, "/today");
  await developers(agent).click();
  await expect(agent.getByRole("heading", { name: "How to connect" })).toBeVisible();
  await expect(agent.getByText(`${site}/mcp`)).toBeVisible();
  await expect(agent.getByText("If the app opens this site in your browser, sign in and agree to what it asks.")).toBeVisible();
  await expect(agent.getByRole("heading", { name: "No connections yet" })).toBeVisible();
  await expect(agent.getByRole("link", { name: "Workspace" })).toHaveCount(0);
  await looksRight(agent, "AI apps without a connection");
  if (SHOTS) await agent.screenshot({ path: `${SHOTS}/mcp-empty.png`, fullPage: true });
  await agent.getByRole("button", { name: "Create a key" }).click();
  const making = agent.getByRole("dialog", { name: "Create a key" });
  await expect(making.getByRole("textbox", { name: "Name" })).toBeFocused();
  await making.getByRole("textbox", { name: "Name" }).fill("My desk app");
  await making.getByLabel("Ends after").selectOption({ label: "7 days" });
  await expect(making.getByLabel("Also let it add things")).not.toBeChecked();
  await looksRight(agent, "the form for a key");
  await agent.keyboard.press("Enter");
  const once = agent.getByRole("dialog", { name: "Your key" });
  await expect(once.getByText("It is not shown again.")).toBeVisible();
  const key = await once.getByLabel("Key", { exact: true }).inputValue();
  expect(key).toMatch(/^invizo_app_/);
  await looksRight(agent, "a new key");
  if (SHOTS) await agent.screenshot({ path: `${SHOTS}/mcp-key-once.png`, mask: [once.getByLabel("Key", { exact: true })] });
  await agent.keyboard.press("Escape");
  await expect(once).toHaveCount(0);
  const mine = agent.locator("section", { has: agent.getByRole("heading", { name: "Your connections" }) });
  await expect(mine.getByText(`Key ending in ${key.slice(-4)}. Reads. Ends`)).toBeVisible();
  await expect(mine.getByText("Not used yet")).toBeVisible();
  expect(await agent.content()).not.toContain(key);

  // The app calls with the key over the network, and the page then says what it called.
  const client = new Client({ name: "My desk app", version: "1.0.0" });
  await client.connect(
    new StreamableHTTPClientTransport(new URL(`${site}/mcp`), { requestInit: { headers: { authorization: `Bearer ${key}` } } }),
  );
  const about = await client.callTool({ name: "about_workspace", arguments: {} });
  expect(JSON.stringify(about.content)).toContain("Dan Agent");
  await client.close();
  await visit(agent, "/developers/mcp");
  await expect(mine.getByText(/^Last used /)).toBeVisible();
  await mine.getByRole("button", { name: /Calls\s*: My desk app/ }).click();
  const calls = agent.getByRole("dialog", { name: "Calls of My desk app" });
  await expect(calls.getByText("about_workspace")).toBeVisible();
  await expect(calls.getByText(/^Answered, /).first()).toBeVisible();
  await looksRight(agent, "the calls of a connection");
  if (SHOTS) await agent.screenshot({ path: `${SHOTS}/mcp-calls.png` });
  await agent.keyboard.press("Escape");

  // A list that does not load says so and can be tried again.
  await agent.route("**/api/apps/connections", (route) => route.abort());
  await agent.reload();
  await expect(agent.getByText("Your connections could not be loaded.")).toBeVisible();
  await agent.unroute("**/api/apps/connections");
  await agent.getByRole("button", { name: "Try again" }).click();
  await expect(mine.getByText("My desk app", { exact: true })).toBeVisible();

  // The same page on a phone, light and dark, and at other widths and 200% zoom.
  for (const theme of ["light", "dark"] as const) {
    const phone = await world.signIn(dan, { ...PHONE, colorScheme: theme });
    await visit(phone, "/developers/mcp");
    if (theme === "dark") await dark(phone);
    await expect(phone.getByText("My desk app", { exact: true })).toBeVisible();
    await looksRight(phone, `AI apps on a phone, ${theme}`);
    await fingerSized(phone, `AI apps on a phone, ${theme}`);
    if (SHOTS) await phone.screenshot({ path: `${SHOTS}/mcp-phone-${theme}.png`, fullPage: true });
    await phone.getByRole("button", { name: /Calls\s*: My desk app/ }).click();
    await expect(phone.getByRole("dialog", { name: "Calls of My desk app" }).getByText("about_workspace")).toBeVisible();
    await looksRight(phone, `the calls on a phone, ${theme}`);
    await fingerSized(phone, `the calls on a phone, ${theme}`);
    await phone.close();
  }
  for (const width of [768, 1920]) {
    await agent.setViewportSize({ width, height: 1000 });
    await looksRight(agent, `AI apps at ${width}`);
  }
  await agent.setViewportSize({ width: 640, height: 360 });
  await looksRight(agent, "AI apps at 200% zoom");
  await agent.setViewportSize({ width: 1280, height: 800 });

  // The admin sees everyone's connections, in the dark too, and ends them all at once.
  await visit(admin, "/developers/mcp/workspace");
  await dark(admin);
  const everyone = admin.locator("section", { has: admin.getByRole("heading", { name: "All connections" }) });
  await expect(everyone.getByText("My desk app", { exact: true })).toBeVisible();
  await expect(everyone.getByText(", Dan Agent", { exact: true })).toBeVisible();
  await looksRight(admin, "AI apps of the workspace in the dark");
  if (SHOTS) await admin.screenshot({ path: `${SHOTS}/mcp-workspace-dark.png`, fullPage: true });
  const small = await world.signIn(boss, { ...PHONE, colorScheme: "dark" });
  await visit(small, "/developers/mcp/workspace");
  await dark(small);
  await expect(small.getByText("My desk app", { exact: true })).toBeVisible();
  await looksRight(small, "AI apps of the workspace on a phone");
  await fingerSized(small, "AI apps of the workspace on a phone");
  if (SHOTS) await small.screenshot({ path: `${SHOTS}/mcp-workspace-phone-dark.png`, fullPage: true });
  await everyone.getByRole("button", { name: "End all connections" }).click();
  const sure = admin.getByRole("alertdialog").or(admin.getByRole("dialog")).last();
  await expect(sure.getByText("The app stops working at once.")).toBeVisible();
  await sure.getByRole("button", { name: "End all connections" }).click();
  await expect(admin.getByText("1 connection ended")).toBeVisible();
  await expect(everyone.getByText("1 ended connection")).toBeVisible();
  const refused = await fetch(`${site}/mcp`, {
    method: "POST",
    headers: {
      authorization: `Bearer ${key}`,
      "content-type": "application/json",
      accept: "application/json, text/event-stream",
    },
    body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/list", params: {} }),
  });
  expect(refused.status).toBe(401);

  // Removing the registered app.
  await apps.getByRole("button", { name: /Remove\s*: Desk helper/ }).click();
  await admin.getByRole("alertdialog").or(admin.getByRole("dialog")).last().getByRole("button", { name: "Remove" }).click();
  await expect(admin.getByText("App removed")).toBeVisible();
  await expect(admin.getByText("No app is registered.")).toBeVisible();
});
