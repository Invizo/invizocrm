import type { CrmContext } from "@/lib/access/context";
import { requireSettings } from "@/lib/access/require";
import { endAllConnections, readAppAccess, saveAppAccess } from "@/lib/apps/connections";
import { appOf, PROVIDERS } from "@/lib/calendar/outside/providers";
import { systemDb, workspaceDb, workspaceTx } from "@/lib/db";
import { recordChange } from "@/lib/history/record";
import { notFound } from "@/lib/http/errors";
import { forgetHealth, needsAttention, readHealth, type Health } from "@/lib/integrations/health";
import { settings } from "@/lib/settings/env";
import { forgetEndpoints } from "@/lib/support/events";

/**
 * Every outside service this product can connect to. The Integrations page, its guide and the data flow table are
 * read from this one list, so a new service is a new entry here and its texts in messages/en/developers.ts
 * (`svc_<id>_name`, `_for`, `_data`, `_fix` and `_guide`).
 */

export const SERVICE_IDS = [
  "ai",
  "aiApps",
  "webhooks",
  "slack",
  "companySignIn",
  "email",
  "channels",
  "calendars",
  "storage",
  "map",
  "addressLookup",
] as const;
export type ServiceId = (typeof SERVICE_IDS)[number];

/** `notSetUp`: the operator of the installation has not entered what the service needs. */
export type ServiceState = "attention" | "connected" | "off" | "notSetUp";

export type ServiceView = {
  id: ServiceId;
  state: ServiceState;
  /** Set up by the operator of the installation, in its settings file, and not in the workspace. */
  operator: boolean;
  /** The one page where this service is set up. */
  setup: string | null;
  connectedBy: string | null;
  connectedAt: string | null;
  lastWorkedAt: string | null;
  /** Set while it needs attention. */
  refusedAt: string | null;
  lastError: string | null;
  /** How many connections of this kind exist, where there can be several. */
  count: number | null;
  canDisconnect: boolean;
};

type By = Pick<CrmContext, "workspaceId" | "access" | "actor" | "user" | "workspace">;
type Found = {
  state: ServiceState;
  by?: string | null;
  at?: Date | null;
  lastWorkedAt?: Date | null;
  refused?: Health;
  count?: number;
};
type Service = {
  id: ServiceId;
  operator?: true;
  setup?: string;
  read: (workspaceId: string, health: Map<string, Health>) => Promise<Found>;
  disconnect?: (by: By) => Promise<void>;
};

const latest = (dates: (Date | null | undefined)[]): Date | null =>
  dates.reduce<Date | null>((best, date) => (date && (!best || date > best) ? date : best), null);

const nameOf = async (workspaceId: string, userId: string | null | undefined): Promise<string | null> =>
  userId
    ? ((await workspaceDb(workspaceId).user.findUnique({ where: { id: userId }, select: { name: true } }))?.name ?? null)
    : null;

/** Who last changed a setting that the history names, and when. */
async function lastSetting(workspaceId: string, where: { recordType: string; recordLabel?: string }) {
  const entry = await workspaceDb(workspaceId).changeEntry.findFirst({
    where: { workspaceId, action: "settings", ...where },
    orderBy: { createdAt: "desc" },
    select: { actorName: true, createdAt: true },
  });
  return { by: entry?.actorName ?? null, at: entry?.createdAt ?? null };
}

/** Webhooks and Slack connections share their table and differ in kind. */
const endpoints = (kind: "webhook" | "slack", setup: string, label: string): Omit<Service, "id"> => ({
  setup,
  async read(workspaceId) {
    const db = workspaceDb(workspaceId);
    const rows = await db.supportEventEndpoint.findMany({
      where: { workspaceId, kind },
      orderBy: { createdAt: "asc" },
      select: { active: true, pausedReason: true, createdById: true, createdAt: true, updatedAt: true },
    });
    if (!rows.length) return { state: "off" };
    const delivered = await db.supportEventDelivery.findFirst({
      where: { workspaceId, status: "delivered", endpoint: { kind } },
      orderBy: { deliveredAt: "desc" },
      select: { deliveredAt: true },
    });
    const paused = rows.find((row) => !row.active && row.pausedReason);
    return {
      ...(paused && { refused: { lastOkAt: null, refusedAt: paused.updatedAt, lastError: paused.pausedReason } }),
      // A connection is paused after ten failed deliveries in a row, with the reason.
      state: paused ? "attention" : "connected",
      by: await nameOf(workspaceId, rows[0].createdById),
      at: rows[0].createdAt,
      lastWorkedAt: delivered?.deliveredAt ?? null,
      count: rows.length,
    };
  },
  async disconnect(by) {
    await workspaceTx(by.workspaceId, async (db) => {
      const { count } = await db.supportEventEndpoint.deleteMany({ where: { workspaceId: by.workspaceId, kind } });
      if (count)
        await recordChange(db, by.workspaceId, by.actor, "settings", subjectOf(by, label), { removed: { from: count, to: 0 } });
    });
    forgetEndpoints(by.workspaceId);
  },
});

const subjectOf = (by: Pick<By, "workspaceId">, label: string) => ({ type: "workspace", id: by.workspaceId, label });

/** A setting of the installation that is there or not. */
const operator = (isSet: () => boolean): Omit<Service, "id"> => ({
  operator: true,
  read: async () => ({ state: isSet() ? "connected" : "notSetUp" }),
});

export const SERVICES: Service[] = [
  {
    id: "ai",
    setup: "/settings/support#ai",
    async read(workspaceId, health) {
      const db = workspaceDb(workspaceId);
      const [providers, workspace] = await Promise.all([
        db.aiProvider.findMany({ where: { workspaceId }, select: { id: true } }),
        db.workspace.findUnique({ where: { id: workspaceId }, select: { aiConsentAt: true, aiConsentById: true } }),
      ]);
      // Nothing is sent to a provider before an admin agreed to it.
      if (!providers.length || !workspace?.aiConsentAt) return { state: "off", count: providers.length };
      const each = providers.map((provider) => health.get(`ai:${provider.id}`));
      return {
        state: each.some(needsAttention) ? "attention" : "connected",
        by: await nameOf(workspaceId, workspace.aiConsentById),
        at: workspace.aiConsentAt,
        lastWorkedAt: latest(each.map((entry) => entry?.lastOkAt)),
        refused: each.find(needsAttention),
        count: providers.length,
      };
    },
    async disconnect(by) {
      await workspaceTx(by.workspaceId, async (db) => {
        const { count } = await db.aiProvider.deleteMany({ where: { workspaceId: by.workspaceId } });
        await db.workspace.update({ where: { id: by.workspaceId }, data: { aiConsentAt: null, aiConsentById: null } });
        await recordChange(db, by.workspaceId, by.actor, "settings", subjectOf(by, "AI providers"), {
          removed: { from: count, to: 0 },
        });
      });
    },
  },
  {
    id: "aiApps",
    setup: "/developers/mcp/workspace",
    async read(workspaceId) {
      const db = workspaceDb(workspaceId);
      if (!(await readAppAccess(workspaceId)).allowed) return { state: "off" };
      const open = await db.appConnection.findMany({
        where: { workspaceId, endedAt: null, expiresAt: { gt: new Date() } },
        select: { lastUsedAt: true },
      });
      return {
        state: "connected",
        ...(await lastSetting(workspaceId, { recordType: "workspace", recordLabel: "AI app access" })),
        lastWorkedAt: latest(open.map((row) => row.lastUsedAt)),
        count: open.length,
      };
    },
    async disconnect(by) {
      await saveAppAccess(by, { allowed: false, roleIds: (await readAppAccess(by.workspaceId)).roleIds });
      await endAllConnections(by);
    },
  },
  { id: "webhooks", ...endpoints("webhook", "/developers/api#webhooks", "Webhooks") },
  { id: "slack", ...endpoints("slack", "/settings/support#slack", "Slack connections") },
  {
    id: "companySignIn",
    setup: "/settings/sign-in",
    async read(workspaceId, health) {
      const db = workspaceDb(workspaceId);
      const row = await db.companySignIn.findUnique({ where: { workspaceId }, select: { enabled: true } });
      if (!row?.enabled) return { state: "off" };
      const worked = await db.signInEntry.findFirst({
        where: { workspaceId, outcome: "ok", method: { not: "PASSWORD" } },
        orderBy: { createdAt: "desc" },
        select: { createdAt: true },
      });
      return {
        state: needsAttention(health.get("companySignIn")) ? "attention" : "connected",
        ...(await lastSetting(workspaceId, { recordType: "sign_in" })),
        lastWorkedAt: worked?.createdAt ?? null,
        refused: health.get("companySignIn"),
      };
    },
    async disconnect(by) {
      await workspaceTx(by.workspaceId, async (db) => {
        const { count } = await db.companySignIn.updateMany({
          where: { workspaceId: by.workspaceId, enabled: true },
          data: { enabled: false },
        });
        if (count)
          await recordChange(
            db,
            by.workspaceId,
            by.actor,
            "settings",
            { type: "sign_in", id: by.workspaceId, label: "Company sign-in" },
            { enabled: { from: true, to: false } },
          );
      });
      // As when it is turned off on its own page: sessions that came through it end.
      await systemDb().session.deleteMany({ where: { onlyWorkspaceId: by.workspaceId, method: { not: "PASSWORD" } } });
    },
  },
  {
    id: "email",
    setup: "/settings/email",
    async read(workspaceId, health) {
      const row = await workspaceDb(workspaceId).mailService.findFirst({ where: { workspaceId, active: true } });
      const note = health.get("email");
      const state = needsAttention(note) ? "attention" : row || settings().SMTP_URL ? "connected" : "notSetUp";
      return {
        state,
        by: await nameOf(workspaceId, row?.createdById),
        at: row?.activeAt,
        lastWorkedAt: note?.lastOkAt,
        refused: note,
      };
    },
  },
  {
    id: "channels",
    setup: "/settings/channels",
    async read(workspaceId, health) {
      const row = await workspaceDb(workspaceId).channelAccount.findUnique({ where: { workspaceId } });
      const note = health.get("telnyx");
      const state = row?.problem || (row && needsAttention(note)) ? "attention" : row ? "connected" : "notSetUp";
      return {
        ...{ state, by: await nameOf(workspaceId, row?.createdById), at: row?.createdAt },
        ...{ lastWorkedAt: note?.lastOkAt, refused: note },
      };
    },
  },
  {
    id: "calendars",
    setup: "/settings/calendars",
    async read(workspaceId) {
      const accounts = await workspaceDb(workspaceId).outsideAccount.findMany({
        where: { workspaceId, calendar: true },
        orderBy: { createdAt: "asc" },
        select: { userId: true, createdAt: true, brokenAt: true, calendars: { select: { checkedAt: true } } },
      });
      if (!accounts.length) return { state: PROVIDERS.some((provider) => appOf(provider)) ? "off" : "notSetUp" };
      const broken = accounts.find((account) => account.brokenAt);
      return {
        state: broken ? "attention" : "connected",
        by: await nameOf(workspaceId, accounts[0].userId),
        at: accounts[0].createdAt,
        lastWorkedAt: latest(accounts.flatMap((account) => account.calendars.map((calendar) => calendar.checkedAt))),
        ...(broken && {
          refused: {
            lastOkAt: null,
            refusedAt: broken.brokenAt,
            lastError: `The account of ${(await nameOf(workspaceId, broken.userId)) ?? "a colleague"} must be connected again.`,
          },
        }),
        count: accounts.length,
      };
    },
  },
  { id: "storage", ...operator(() => Boolean(settings().STORAGE_ENDPOINT)) },
  { id: "map", ...operator(() => Boolean(settings().MAP_STYLE_URL)) },
  { id: "addressLookup", ...operator(() => Boolean(settings().GEOCODER_URL)) },
];

const ORDER: ServiceState[] = ["attention", "connected", "off", "notSetUp"];

/** The list as the page shows it: what needs attention first, then in the order above. Never a key, address or password. */
export async function listServices(by: By): Promise<ServiceView[]> {
  requireSettings(by, "developers");
  return readServices(by);
}

/** The same list for the health page, whose own right was checked before. */
export async function readServices(by: Pick<By, "workspaceId">): Promise<ServiceView[]> {
  const health = await readHealth(by.workspaceId);
  const views = await Promise.all(
    SERVICES.map(async (service): Promise<ServiceView> => {
      const found = await service.read(by.workspaceId, health);
      return {
        id: service.id,
        state: found.state,
        operator: Boolean(service.operator),
        setup: service.setup ?? null,
        connectedBy: found.by ?? null,
        connectedAt: found.at?.toISOString() ?? null,
        lastWorkedAt: found.lastWorkedAt?.toISOString() ?? null,
        refusedAt: (found.state === "attention" && found.refused?.refusedAt?.toISOString()) || null,
        lastError: (found.state === "attention" && found.refused?.lastError) || null,
        count: found.count ?? null,
        canDisconnect: Boolean(service.disconnect) && (found.state === "connected" || found.state === "attention"),
      };
    }),
  );
  return views.sort((a, b) => ORDER.indexOf(a.state) - ORDER.indexOf(b.state));
}

/** Takes the workspace's side of a service away: saved keys and addresses are deleted, and nothing more is sent. */
export async function disconnectService(by: By, id: string): Promise<void> {
  requireSettings(by, "developers");
  const service = SERVICES.find((entry) => entry.id === id);
  if (!service?.disconnect) throw notFound("This service");
  await service.disconnect(by);
  await forgetHealth(by.workspaceId, service.id);
}
