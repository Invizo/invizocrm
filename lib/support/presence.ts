import { workspaceDb } from "@/lib/db";
import { websiteRules } from "@/lib/support/effective-settings";
import { businessMinutesBetween, type BusinessHours } from "@/lib/support/targets";
import type { Tenant } from "@/lib/support/tenant";

/**
 * How long one heartbeat keeps a member online. Browsers slow the timers of a background tab to about once a
 * minute, so this has to cover two such beats with room to spare.
 */
export const ONLINE_WINDOW_MS = 150_000;

export type PresenceStatus = "ONLINE" | "BUSY" | "AWAY";

/**
 * Sent every ~30 seconds from any signed-in page, in a visible or a background tab. One heartbeat covers every
 * website: a member is online for the whole inbox or not at all. Without `status` the member's own last choice
 * stands, so a second tab cannot undo it. Returns the status now stored.
 */
export async function beat(
  workspaceId: string,
  userId: string,
  now = new Date(),
  status?: PresenceStatus,
): Promise<PresenceStatus> {
  const db = workspaceDb(workspaceId);
  const row = await db.supportPresence.upsert({
    where: { workspaceId_userId: { workspaceId, userId } },
    create: { workspaceId, userId, lastSeenAt: now, status: status ?? "ONLINE" },
    update: { lastSeenAt: now, ...(status ? { status } : {}) },
  });
  return row.status as PresenceStatus;
}

/** The member's chosen status, or null for someone who has never worked in the support inbox. */
export async function storedStatus(workspaceId: string, userId: string): Promise<PresenceStatus | null> {
  const db = workspaceDb(workspaceId);
  const row = await db.supportPresence.findUnique({
    where: { workspaceId_userId: { workspaceId, userId } },
    select: { status: true },
  });
  return (row?.status as PresenceStatus | undefined) ?? null;
}

export function withinBusinessHours(hours: BusinessHours, now: Date) {
  return businessMinutesBetween(now, new Date(now.getTime() + 60_000), hours) > 0;
}

export async function isAgentOnline(workspaceId: string, now = new Date()) {
  const db = workspaceDb(workspaceId);
  const count = await db.supportPresence.count({
    where: { workspaceId, lastSeenAt: { gte: new Date(now.getTime() - ONLINE_WINDOW_MS) }, status: "ONLINE" },
  });
  return count > 0;
}

/** Chat is live only when an agent is signed in with status Online and it is inside business hours. */
export async function chatAvailability(tenant: Tenant, now = new Date()) {
  const { hours } = await websiteRules(tenant);
  const inHours = withinBusinessHours(hours, now);
  const online = inHours && (await isAgentOnline(tenant.workspaceId, now));
  return { online, inHours };
}
