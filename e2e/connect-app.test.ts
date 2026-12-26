import { createHash, randomBytes } from "node:crypto";
import { mkdirSync } from "node:fs";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { Client, StreamableHTTPClientTransport } from "@modelcontextprotocol/client";
import { saveAppAccess } from "@/lib/apps/connections";
import { PASSWORD, contextOf, makeRole } from "@/tests/support/people";
import { fingerSized, looksRight, PHONE } from "./support/look";
import { expect, test } from "./support/world";

const SHOTS = process.env.SHOTS;
if (SHOTS) mkdirSync(SHOTS, { recursive: true });

/** The app's own page on this computer, where a person lands after their answer. */
async function startApp() {
  const server = createServer((_request, response) => {
    response.writeHead(200, { "content-type": "text/html; charset=utf-8" });
    response.end("<!doctype html><title>Desk helper</title><h1>Back in Desk helper</h1>");
  });
  await new Promise<void>((done) => server.listen(0, "127.0.0.1", done));
  const back = `http://127.0.0.1:${(server.address() as AddressInfo).port}/back`;
  return { back, close: () => new Promise((done) => server.close(done)) };
}

test("an app sends a person here, they sign in, read what it asks and agree, and the app works as them", async ({ world }) => {
  test.setTimeout(240_000);
  const site = world.address.replace(/\/$/, "");
  const role = await makeRole(world.workspaceId, "Agent");
  const boss = await world.person("Ada Boss", "admin");
  const dan = await world.person("Dan Agent", "agent", { roleIds: [role] });
  const admin = await contextOf(boss.id, world.workspaceId);
  await saveAppAccess(admin, { allowed: true, roleIds: [] });
  const app = await startApp();

  // An admin registers the app, through the same address the page for it will use.
  const office = await world.signIn(boss);
  await office.goto("/today");
  const registered = await office.evaluate(async (returnAddress) => {
    const answer = await fetch("/api/apps/registered", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ name: "Desk helper", returnAddresses: [returnAddress] }),
    });
    return (await answer.json()) as { clientId: string; clientSecret: string | null };
  }, app.back);
  expect(registered.clientId).toBeTruthy();
  expect(registered.clientSecret).toBeNull();

  const verifier = randomBytes(32).toString("base64url");
  const start = (more: Record<string, string> = {}) =>
    `/api/auth/oauth2/authorize?${new URLSearchParams({
      ...{ response_type: "code", client_id: registered.clientId, redirect_uri: app.back, state: "from-the-app" },
      ...{ code_challenge: createHash("sha256").update(verifier).digest("base64url"), code_challenge_method: "S256" },
      ...{ scope: "crm.read crm.write offline_access", resource: `${site}/mcp` },
      ...more,
    })}`;

  // The person is not signed in: they sign in first and arrive at the question, not at the home page.
  const page = await world.browser();
  await page.goto(start());
  await expect(page.getByRole("heading", { name: "Sign in to your agency" })).toBeVisible();
  await page.getByLabel("Email").fill(dan.email);
  await page.getByLabel("Password", { exact: true }).fill(PASSWORD);
  await page.getByRole("button", { name: "Sign in" }).click();
  await expect(page.getByRole("heading", { name: "Connect Desk helper to Harbour Homes?" })).toBeVisible();
  await expect(page.getByText("Registered by an admin of this workspace")).toBeVisible();
  await expect(page.getByText(new URL(app.back).host)).toBeVisible();
  await expect(page.getByText(dan.email)).toBeVisible();
  const tick = page.getByLabel("Also let it add things");
  await expect(tick).not.toBeChecked();
  await looksRight(page, "the agreement page on a laptop");
  if (SHOTS) await page.screenshot({ path: `${SHOTS}/agree-laptop.png`, fullPage: true });
  for (const width of [768, 1920]) {
    await page.setViewportSize({ width, height: 1000 });
    await looksRight(page, `the agreement page at ${width}`);
    if (SHOTS) await page.screenshot({ path: `${SHOTS}/agree-${width}.png` });
  }
  // What a laptop shows at 200% zoom.
  await page.setViewportSize({ width: 640, height: 360 });
  await looksRight(page, "the agreement page at 200% zoom");
  await page.getByRole("button", { name: "Connect Desk helper" }).scrollIntoViewIfNeeded();
  await expect(page.getByRole("button", { name: "Connect Desk helper" })).toBeInViewport();
  if (SHOTS) await page.screenshot({ path: `${SHOTS}/agree-zoom.png` });
  await page.setViewportSize({ width: 1280, height: 800 });

  // With the keyboard only: the tick, then the two answers, in the order they are read.
  await tick.focus();
  await page.keyboard.press("Space");
  await expect(tick).toBeChecked();
  await page.keyboard.press("Tab");
  await expect(page.getByRole("button", { name: "Connect Desk helper" })).toBeFocused();
  await page.keyboard.press("Tab");
  await expect(page.getByRole("button", { name: "Do not connect" })).toBeFocused();
  await page.keyboard.press("Shift+Tab");
  await page.keyboard.press("Enter");
  await expect(page.getByRole("heading", { name: "Back in Desk helper" })).toBeVisible();
  const landed = new URL(page.url());
  expect(landed.searchParams.get("state")).toBe("from-the-app");
  const code = landed.searchParams.get("code") ?? "";
  expect(code).toBeTruthy();

  // The app fetches its token and calls with it, over the network like any app.
  const answer = await fetch(`${site}/api/auth/oauth2/token`, {
    method: "POST",
    headers: { "content-type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({
      ...{ grant_type: "authorization_code", code, redirect_uri: app.back, client_id: registered.clientId },
      ...{ code_verifier: verifier, resource: `${site}/mcp` },
    }),
  });
  const tokens = (await answer.json()) as { access_token?: string; scope?: string };
  expect(answer.status, JSON.stringify(tokens)).toBe(200);
  expect(tokens.scope).toBe("crm.read crm.write offline_access");
  const client = new Client({ name: "Desk helper", version: "1.0.0" });
  await client.connect(
    new StreamableHTTPClientTransport(new URL(`${site}/mcp`), {
      requestInit: { headers: { authorization: `Bearer ${tokens.access_token}` } },
    }),
  );
  const about = await client.callTool({ name: "about_workspace", arguments: {} });
  expect(JSON.stringify(about.structuredContent ?? about.content)).toContain("Dan Agent");
  await client.close();

  // On a phone, in the dark, a person who already agreed is asked again when the app asks for it, and says no.
  const phone = await world.signIn(dan, { ...PHONE, colorScheme: "dark" });
  await phone.goto(start({ prompt: "consent" }));
  await expect(phone.getByRole("heading", { name: "Connect Desk helper to Harbour Homes?" })).toBeVisible();
  await expect(phone.getByText("You connected this app before.")).toBeVisible();
  await expect(phone.getByLabel("Also let it add things")).toBeChecked();
  await looksRight(phone, "the agreement page on a phone in the dark");
  await fingerSized(phone, "the agreement page on a phone");
  if (SHOTS) await phone.screenshot({ path: `${SHOTS}/agree-phone-dark.png`, fullPage: true });
  await phone.getByRole("button", { name: "Do not connect" }).click();
  await expect(phone.getByRole("heading", { name: "Back in Desk helper" })).toBeVisible();
  expect(new URL(phone.url()).searchParams.get("error")).toBe("access_denied");
  expect(new URL(phone.url()).searchParams.get("code")).toBeNull();

  // A return address the app did not register: the person stays here and reads why.
  await page.goto(start({ redirect_uri: "https://elsewhere.example/back" }));
  await expect(page.getByRole("heading", { name: "This request no longer works" })).toBeVisible();
  await expect(page.getByText("Nothing was connected.")).toBeVisible();
  expect(new URL(page.url()).origin).toBe(site);
  await looksRight(page, "a request that is not right");
  if (SHOTS) await page.screenshot({ path: `${SHOTS}/agree-invalid.png` });

  // The workspace no longer allows AI apps: the page says so and offers the way back.
  await saveAppAccess(admin, { allowed: false, roleIds: [] });
  await phone.goto(start({ prompt: "consent" }));
  await expect(phone.getByRole("heading", { name: "AI apps are not allowed in Harbour Homes" })).toBeVisible();
  await looksRight(phone, "the agreement page when apps are off");
  await fingerSized(phone, "the agreement page when apps are off");
  if (SHOTS) await phone.screenshot({ path: `${SHOTS}/agree-off-phone-dark.png`, fullPage: true });
  await phone.getByRole("button", { name: "Go back to the app" }).click();
  await expect(phone.getByRole("heading", { name: "Back in Desk helper" })).toBeVisible();
  expect(new URL(phone.url()).searchParams.get("error")).toBe("access_denied");
  await app.close();
});
