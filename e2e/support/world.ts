import { randomBytes, randomInt } from "node:crypto";
import { test as base, expect, type Browser, type BrowserContext, type Page } from "@playwright/test";
import type { SupportLevel } from "@prisma/client";
import { closeDb, systemDb } from "@/lib/db";
import { appAddress } from "@/lib/settings/address";
import { closeRateLimit } from "@/lib/security/rate-limit";
import { THEME_COOKIE } from "@/lib/theme";
import { makePerson, makeWorkspace, PASSWORD, removeWorkspaces, stamp } from "@/tests/support/people";
import { makeWebsite } from "@/tests/support/support";
import { startSite, type Site } from "./site";

const EVERY_DAY = (hours: [number, number] | null) =>
  Object.fromEntries(["mon", "tue", "wed", "thu", "fri", "sat", "sun"].map((day) => [day, hours]));
export const ALWAYS = { timezone: "UTC", days: EVERY_DAY([0, 1440]) };
/** Closed today and tomorrow, whatever the day of the test. */
export const closedNow = () => {
  const days = EVERY_DAY([540, 1020]);
  for (const ahead of [0, 1])
    days[["sun", "mon", "tue", "wed", "thu", "fri", "sat"][(new Date().getUTCDay() + ahead) % 7]] = null;
  return { timezone: "UTC", days };
};

export type Person = { id: string; name: string; email: string };

async function makeWorld(browser: Browser) {
  const workspaceId = await makeWorkspace("Harbour Homes");
  const tenant = await makeWebsite(workspaceId, "Harbour Homes");
  const key = `wk_${randomBytes(18).toString("base64url")}`;
  await systemDb().supportWidget.create({
    data: { workspaceId, websiteId: tenant.websiteId, key, allowedDomains: ["localhost"] },
  });
  const contexts: BrowserContext[] = [];
  const sites: Site[] = [];
  const script = `<script async src="${appAddress("/support-widget.js")}" data-key="${key}"></script>`;

  const world = {
    workspaceId,
    tenant,
    websiteId: tenant.websiteId,
    address: appAddress(),
    hours: (businessHours: object) =>
      systemDb().supportWorkspaceSettings.upsert({
        where: { workspaceId },
        create: { workspaceId, businessHours },
        update: { businessHours },
      }),
    widget: (data: object) => systemDb().supportWidget.updateMany({ where: { workspaceId }, data }),
    /** First words, name and email of every conversation, sorted by the words. */
    requesters: async () => {
      const tickets = await systemDb().supportTicket.findMany({
        where: { workspaceId },
        select: {
          requesterName: true,
          requesterEmail: true,
          messages: { where: { authorType: "VISITOR" }, orderBy: { createdAt: "asc" }, take: 1, select: { body: true } },
        },
      });
      return tickets
        .map((ticket) => [ticket.messages[0]?.body ?? "", ticket.requesterName, ticket.requesterEmail] as const)
        .sort((a, b) => a[0].localeCompare(b[0]));
    },
    /** A website on its own address with the chat script. Only `localhost` is an allowed domain; browsers lead every `*.localhost` to this machine too. */
    site: async (hostname = "localhost"): Promise<Site> => {
      const site = await startSite(script, hostname);
      sites.push(site);
      return site;
    },
    person: async (name: string, level: SupportLevel | "admin" | null, more: { roleIds?: string[] } = {}): Promise<Person> => {
      const email = `${name.toLowerCase().replace(/\W+/g, ".")}-${stamp()}@example.com`;
      const id = await makePerson(workspaceId, level === "admin" ? "ADMIN" : "REGULAR", {
        name,
        email,
        password: true,
        supportLevel: level === "admin" ? null : level,
        ...more,
      });
      return { id, name, email };
    },
    /** A separate browser for a visitor or a signed-in person. */
    browser: async (options: Parameters<Browser["newContext"]>[0] = {}): Promise<Page> => {
      const context = await browser.newContext({
        baseURL: appAddress(),
        viewport: { width: 1280, height: 800 },
        locale: "en-US",
        timezoneId: "UTC",
        ...options,
      });
      contexts.push(context);
      // The app is light unless a person chooses. Tests choose through the browser's own color scheme.
      await context.addCookies([{ name: THEME_COOKIE, value: "device", url: appAddress() }]);
      return context.newPage();
    },
    signIn: async (person: Person, options: Parameters<Browser["newContext"]>[0] = {}): Promise<Page> => {
      const page = await world.browser(options);
      const answer = await page.request.post("/api/auth/sign-in/email", {
        data: { email: person.email, password: PASSWORD },
        headers: {
          origin: appAddress().replace(/\/$/, ""),
          // An address of their own: a production build limits how often one address may sign in.
          "x-forwarded-for": `10.${randomInt(256)}.${randomInt(256)}.${randomInt(1, 255)}`,
        },
      });
      expect(answer.status(), await answer.text()).toBe(200);
      return page;
    },
    close: async () => {
      await Promise.all(contexts.map((context) => context.close()));
      await Promise.all(sites.map((site) => site.close()));
      await removeWorkspaces(workspaceId);
    },
  };
  return world;
}

export type World = Awaited<ReturnType<typeof makeWorld>>;

/** Each test gets a workspace of its own, which is removed again afterwards. */
export const test = base.extend<{ world: World }, { connections: void }>({
  world: async ({ browser }, give) => {
    const world = await makeWorld(browser);
    try {
      await give(world);
    } finally {
      await world.close();
    }
  },
  connections: [
    async ({}, give) => {
      await give();
      await closeRateLimit();
      await closeDb();
    },
    { scope: "worker", auto: true },
  ],
});

/** The chat inside a website: its launcher on the page and everything within its frame. */
export function chatOn(page: Page) {
  const frame = page.frameLocator('iframe[title="Support chat"]');
  return {
    frame,
    launcher: page.getByRole("button", { name: /support chat|support message/ }),
    open: async () => {
      await page.getByRole("button", { name: "Open support chat" }).click();
      await expect(frame.getByRole("button", { name: "Close chat" })).toBeVisible();
    },
    say: async (text: string) => {
      await frame.getByRole("textbox", { name: /^(Message|Ask a question)/ }).fill(text);
      await frame.getByRole("button", { name: "Send message" }).click();
    },
  };
}

export { expect };
