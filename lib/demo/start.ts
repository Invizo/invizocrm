import { randomBytes } from "node:crypto";
import { readdir, readFile } from "node:fs/promises";
import { join } from "node:path";
import { buildContext, type CrmContext } from "@/lib/access/context";
import { saveSchedule } from "@/lib/calendar/schedule";
import { workspaceDb, workspaceTx, systemDb } from "@/lib/db";
import { SCRIPT_GREETING, SCRIPT_NAME } from "@/lib/demo/assistant";
import { DEMO_DOMAIN } from "@/lib/demo/database";
import { limitKey } from "@/lib/demo/gate";
import { photoRow, type Drawing } from "@/lib/demo/photos";
import { ApiError, notFound } from "@/lib/http/errors";
import { addFile, runMove, startMove } from "@/lib/moves/moves";
import { isTimeZone } from "@/lib/regions";
import { limitUse } from "@/lib/security/rate-limit";
import { seal } from "@/lib/security/encrypt";
import { settings } from "@/lib/settings/env";
import { createArticle, createCollection, setArticleStatus } from "@/lib/support/help";
import { requireTenant } from "@/lib/support/tenant";
import { sendChatMessage } from "@/lib/support/chat";
import { markTestPassed, saveProfile, setEnabled } from "@/lib/support-bot/profile";
import { createTextSource } from "@/lib/support-bot/sources";
import { addExamples } from "@/lib/workspace/examples";
import { startWorkspace } from "@/lib/workspace/start";

export const DEMO_HOURS = 24;
const STARTS_PER_ADDRESS = 3;
const KEY_PURPOSE = "ai-provider";

/** Pictures for homes of examples/agency. The public ones have a page, and the chat finds them. */
const HOMES: { name: string; photos: Drawing[]; open?: true }[] = [
  { name: "14 Harbour Street", photos: ["flats", "room"], open: true },
  { name: "8 Chapel Lane", photos: ["house", "room"], open: true },
  { name: "31 Market Row", photos: ["terrace", "room"], open: true },
  { name: "Flat 6, 2 Quay Road", photos: ["flats", "room"], open: true },
  { name: "6 Lighthouse Road", photos: ["house", "room"] },
  { name: "52 Elm Avenue", photos: ["house"] },
  { name: "Loft 9, 21 Foundry Way", photos: ["flats", "room"] },
  { name: "Flat 2, 77 Station Avenue", photos: ["flats"] },
  { name: "12 Park Terrace", photos: ["terrace"] },
  { name: "3 Anchor Close", photos: ["house"] },
];
const AGENCY = join(process.cwd(), "examples", "agency");
/** The day the files were written for. Their dates move along, so a deal that closes in three weeks always does. */
const WRITTEN = Date.UTC(2026, 11, 26);

/** The people, homes, deals and notes of examples/agency, brought in the way an agency brings in its own files. */
async function bringIn(boss: CrmContext, now: Date): Promise<void> {
  const days = Math.floor((now.getTime() - WRITTEN) / 86_400_000);
  const moved = (day: string) => new Date(Date.parse(`${day}T00:00:00Z`) + days * 86_400_000).toISOString().slice(0, 10);
  const { id } = await startMove(boss);
  for (const name of (await readdir(AGENCY)).filter((file) => file.endsWith(".csv")).sort()) {
    const text = (await readFile(join(AGENCY, name), "utf8")).replace(/\b\d{4}-\d{2}-\d{2}\b/g, moved);
    await addFile(boss, id, { name, bytes: new TextEncoder().encode(text) });
  }
  await runMove(boss, id);
}

/** The admin role of the demo sees everything; what they may do is decided in lib/demo/gate.ts. */
export type Visitor = { userId: string; workspaceId: string };

/** How many workspaces one address, one day and the whole server may have. Nothing is counted when the server is full. */
export async function mayStart(address: string | null): Promise<void> {
  const { DEMO_WORKSPACES, DEMO_STARTS_PER_DAY } = settings();
  const live = await systemDb().workspace.count({ where: { demoUntil: { not: null } } });
  if (live >= DEMO_WORKSPACES)
    throw new ApiError(
      503,
      "demo_full",
      "All places in the demo are taken. Each one is free again after a day. Try again later.",
    );
  const said = (message: string) => (error: unknown) => {
    throw error instanceof ApiError && error.status === 429 ? new ApiError(429, "demo_limit", message) : error;
  };
  await limitUse(`demo:start:${limitKey(address)}`, STARTS_PER_ADDRESS, 86_400).catch(
    said("This connection has started the demo several times today. Try again tomorrow."),
  );
  await limitUse("demo:starts", DEMO_STARTS_PER_DAY, 86_400).catch(
    said("The demo was started very often today. Try again tomorrow."),
  );
}

/** A workspace of the visitor's own with example data, and the two people in it. */
export async function startDemo(address: string | null, wanted: { timeZone?: string }, now = new Date()): Promise<Visitor> {
  if (!settings().DEMO_MODE) throw notFound("Page");
  await mayStart(address);
  const timeZone = wanted.timeZone && isTimeZone(wanted.timeZone) ? wanted.timeZone : "America/New_York";
  const mark = randomBytes(9).toString("hex");
  const { userId, samId, workspaceId } = await systemDb().$transaction(
    async (tx) => {
      const person = (name: string, start: string) =>
        tx.user.create({ data: { name, email: `${start}-${mark}@${DEMO_DOMAIN}`, emailVerified: true } });
      const you = await person("Demo visitor", "visitor");
      const sam = await person("Sam Rivera", "sam");
      const id = await startWorkspace(tx, {
        ...{ name: "Harbour Homes", adminId: you.id, adminName: you.name, timeZone },
        ...{ country: "US", currency: "USD", areaUnit: "sqft", manyOfOneName: true },
      });
      await tx.workspace.update({
        where: { id },
        data: { demoUntil: new Date(now.getTime() + DEMO_HOURS * 3_600_000), aiConsentAt: now },
      });
      return { userId: you.id, samId: sam.id, workspaceId: id };
    },
    { timeout: 20_000 },
  );
  await fill(workspaceId, userId, samId, timeZone, now);
  return { userId, workspaceId };
}

async function fill(workspaceId: string, userId: string, samId: string, timeZone: string, now: Date): Promise<void> {
  const db = workspaceDb(workspaceId);
  const agent = await db.role.findFirst({ where: { name: "Agent" }, select: { id: true } });
  const member = await db.membership.create({ data: { workspaceId, userId: samId, kind: "REGULAR", supportLevel: "agent" } });
  if (agent) await db.memberRole.create({ data: { workspaceId, membershipId: member.id, roleId: agent.id } });
  const built = await buildContext(userId, workspaceId);
  if (built.state !== "ok") throw new Error(`The demo workspace cannot be opened: ${built.state}`);
  const boss = built.context;
  await addExamples(boss);
  for (const person of [userId, samId])
    await saveSchedule(boss, person, {
      timeZone,
      hours: Object.fromEntries([1, 2, 3, 4, 5, 6, 7].map((day) => [day, [["09:00", "17:00"]]])) as never,
      ...{ bufferMinutes: 15, viewingMinutes: 30, noticeMinutes: 60 },
    });
  await bringIn(boss, now);
  for (const { name, photos, open } of HOMES) {
    const publicSlug = `${name.toLowerCase().replace(/[^a-z0-9]+/g, "-")}-${randomBytes(4).toString("hex")}`;
    const { id } = await db.property.findFirstOrThrow({ where: { name }, select: { id: true } });
    const home = await db.property.update({
      where: { id },
      data: { assignedToId: samId, ...(open && { status: "ACTIVE", publicSlug, publishedAt: now }) },
    });
    const rows = await Promise.all(photos.map((photo, position) => photoRow(workspaceId, home.id, photo, position)));
    await workspaceTx(workspaceId, async (tx) => {
      await tx.file.createMany({ data: rows.map(({ file }) => file) });
      await tx.propertyPhoto.createMany({ data: rows.map(({ photo }) => photo) });
    });
  }
  await openChat(workspaceId);
}

const ALWAYS = Object.fromEntries(["mon", "tue", "wed", "thu", "fri", "sat", "sun"].map((day) => [day, [0, 1440]]));

/** The agency's website with its chat, help articles, and the script that answers in place of an AI service. */
async function openChat(workspaceId: string): Promise<void> {
  const db = workspaceDb(workspaceId);
  const website = await db.website.create({
    data: { workspaceId, name: "Harbour Homes", slug: "harbour-homes" },
    select: { id: true },
  });
  const tenant = await requireTenant({ workspaceId, websiteId: website.id });
  await db.supportWidget.create({
    data: {
      ...{ workspaceId, websiteId: website.id, key: `wk_${randomBytes(18).toString("base64url")}` },
      allowedDomains: [new URL(settings().APP_URL).hostname],
    },
  });
  await db.supportWorkspaceSettings.upsert({
    where: { workspaceId },
    create: { workspaceId, businessHours: { timezone: "UTC", days: ALWAYS } },
    update: { businessHours: { timezone: "UTC", days: ALWAYS } },
  });
  const buying = await createCollection(tenant, { title: "Buying and renting" });
  for (const [title, body] of [
    [
      "How do viewings work?",
      "Choose a home and ask in the chat for a time. The agent who looks after the home meets you there. You can move or cancel the viewing with the link in the email.",
    ],
    ["Which papers do I need to rent?", "Bring a photo ID, proof of income and the name of your last landlord."],
    ["When is the office open?", "The office is open every day from nine to five. The chat answers at any time."],
  ]) {
    const { id } = await createArticle(tenant, { title, collectionId: buying.id, body });
    await setArticleStatus(tenant, id, "PUBLISHED");
  }
  await createTextSource(tenant, {
    title: "Parking",
    content: "## Parking\n\nHomes in the Harbor have places in the courtyard. In the Old Town you need a permit from the town.",
  });
  await db.aiProvider.create({
    data: {
      ...{ workspaceId, kind: "other", name: "Scripted stand-in, no AI", baseUrl: "https://script.demo.invalid/v1" },
      ...{ model: "demo-script", keyEncrypted: seal("no-key", KEY_PURPOSE), keyHint: "none" },
    },
  });
  await saveProfile(tenant, {
    ...{ name: SCRIPT_NAME, greeting: SCRIPT_GREETING, tone: "friendly", topics: [], sensitiveTopics: [], minConfidence: 0.6 },
    ...{ accentColor: null, answerMode: "ai_first" },
  });
  await markTestPassed(tenant);
  await setEnabled(tenant, true);
  await sendChatMessage(
    tenant,
    `demo-${randomBytes(6).toString("hex")}`,
    { message: "Is parking included at 14 Harbour Street? And could I see it this week?" },
    { skipBot: true, requester: { name: "Priya Raman", email: "priya.raman@example.com" } },
  );
}
