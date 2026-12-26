/**
 * Sends the events about the main records (./queue-event). What the receiver gets is built when the event is first sent
 * and then kept, so every later try and every "send again" carries the same content.
 */
import type { Prisma } from "@prisma/client";
import { mergeRoles, type Access } from "@/lib/access/permissions";
import { API_TYPES } from "@/lib/api/choices";
import { rulesOfKey } from "@/lib/api/keys";
import { RESOURCES } from "@/lib/api/resources";
import { systemDb, workspaceDb } from "@/lib/db";
import { SYSTEM_ACTOR } from "@/lib/history/record";
import { enqueueDelivery, EVENT_API_VERSION } from "@/lib/support/events";
import { isPending } from "@/lib/webhooks/queue-event";

/** Reads every kind of record and changes nothing, like a key that an admin gave all kinds to read. */
const readAll = (): Access => ({
  userId: "",
  admin: false,
  rights: mergeRoles([rulesOfKey({ types: [...API_TYPES], mayWrite: false })]),
  teamIds: [],
  teamUserIds: [],
  removeCreated: false,
});

export type RecordPayload = {
  id: string;
  type: string;
  created: string;
  apiVersion: string;
  data: { record: Record<string, unknown>; changed: string[] };
};

/**
 * What a webhook receives for a record event: the record as the API gives it, and the names of the fields that
 * changed. A record that is gone is named by its id and its last name.
 */
export async function recordPayload(
  workspaceId: string,
  delivery: { eventId: string; eventType: string; payload: unknown; createdAt: Date },
): Promise<RecordPayload | null> {
  if (!isPending(delivery.payload)) return null;
  const { kind, id, name, changed } = delivery.payload.pending;
  const workspace = await systemDb().workspace.findUnique({ where: { id: workspaceId } });
  const resource = RESOURCES.find((entry) => entry.type === kind);
  const by = workspace && { workspaceId, workspace, access: readAll(), actor: SYSTEM_ACTOR, defaultTeamId: null };
  const found =
    by && resource && !delivery.eventType.endsWith(".deleted")
      ? ((await resource.read(by, id).catch(() => null)) as Record<string, unknown> | null)
      : null;
  return {
    id: delivery.eventId,
    type: delivery.eventType,
    created: delivery.createdAt.toISOString(),
    apiVersion: EVENT_API_VERSION,
    data: { record: found ?? { id, name }, changed },
  };
}

/** The payload as it is sent. A record event is built on its first try and kept from then on. */
export async function payloadToSend(
  workspaceId: string,
  delivery: { id?: string; eventId: string; eventType: string; payload: unknown; createdAt?: Date },
): Promise<unknown> {
  const built = await recordPayload(workspaceId, { ...delivery, createdAt: delivery.createdAt ?? new Date() });
  if (!built) return delivery.payload;
  if (delivery.id)
    await workspaceDb(workspaceId).supportEventDelivery.update({
      where: { id: delivery.id },
      data: { payload: built as unknown as Prisma.InputJsonValue },
    });
  return built;
}

/**
 * Queues deliveries that were written but never tried, for example because the queue was down when the record
 * changed. Run by the worker every minute. A delivery already in the queue is not queued twice.
 */
export async function sweepDeliveries(now = new Date()): Promise<{ queued: number }> {
  const waiting = await systemDb().supportEventDelivery.findMany({
    where: {
      status: "pending",
      attempts: 0,
      nextTryAt: null,
      isTest: false,
      createdAt: { lt: new Date(now.getTime() - 60_000) },
    },
    select: { id: true, workspaceId: true },
    take: 200,
  });
  for (const delivery of waiting) await enqueueDelivery({ workspaceId: delivery.workspaceId, deliveryId: delivery.id });
  return { queued: waiting.length };
}
