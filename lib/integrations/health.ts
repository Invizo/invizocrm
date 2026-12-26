import { workspaceDb } from "@/lib/db";

/**
 * When an outside service last worked for a workspace and when it last refused the saved access. The Integrations
 * page reads this. A note never fails the work it belongs to, and the same note is written at most every five minutes.
 */

const EVERY_MS = 5 * 60_000;
const written = new Map<string, number>();

async function note(
  workspaceId: string,
  service: string,
  field: "lastOkAt" | "refusedAt",
  now: Date,
  reason?: string,
): Promise<void> {
  const about = { [field]: now, ...(reason && { lastError: reason.slice(0, 300) }) };
  const key = `${workspaceId}:${service}:${field}`;
  if (now.getTime() - (written.get(key) ?? 0) < EVERY_MS) return;
  written.set(key, now.getTime());
  try {
    await workspaceDb(workspaceId).serviceHealth.upsert({
      where: { workspaceId_service: { workspaceId, service } },
      create: { workspaceId, service, ...about },
      update: about,
    });
  } catch (error) {
    written.delete(key);
    console.error(`[integrations] could not note ${service}`, error instanceof Error ? error.message.slice(0, 200) : "");
  }
}

export const noteWorked = (workspaceId: string, service: string, now = new Date()) => note(workspaceId, service, "lastOkAt", now);
/** The service answered that the saved key, password or token is not accepted. `reason`: in plain words, without an address. */
export const noteRefused = (workspaceId: string, service: string, now = new Date(), reason?: string) =>
  note(workspaceId, service, "refusedAt", now, reason);

export type Health = { lastOkAt: Date | null; refusedAt: Date | null; lastError?: string | null };
/** Refused, and it has not worked since. */
export const needsAttention = (health: Health | undefined): boolean =>
  Boolean(health?.refusedAt && (!health.lastOkAt || health.refusedAt > health.lastOkAt));

export async function readHealth(workspaceId: string): Promise<Map<string, Health>> {
  const rows = await workspaceDb(workspaceId).serviceHealth.findMany({ where: { workspaceId } });
  return new Map(
    rows.map((row) => [row.service, { lastOkAt: row.lastOkAt, refusedAt: row.refusedAt, lastError: row.lastError }]),
  );
}

/** After a service was disconnected or set up again, what it said before no longer counts. */
export async function forgetHealth(workspaceId: string, service: string): Promise<void> {
  await workspaceDb(workspaceId).serviceHealth.deleteMany({
    where: { workspaceId, OR: [{ service }, { service: { startsWith: `${service}:` } }] },
  });
  for (const key of written.keys()) if (key.startsWith(`${workspaceId}:${service}`)) written.delete(key);
}
