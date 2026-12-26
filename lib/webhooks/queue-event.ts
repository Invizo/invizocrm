/**
 * Events about the main records for the workspace's webhooks, written in the transaction that makes the change, so one
 * does not happen without the other. Kept apart from ./record-events, which reads records: the history calls this, and
 * records write history.
 */
import type { Prisma } from "@prisma/client";
import type { Tx } from "@/lib/db";
import type { Changes, HistoryAction, HistorySubject } from "@/lib/history/record";
import { RECORD_EVENT_KINDS, type RecordEventKind, type RecordEventType } from "@/lib/support/event-types";
import { activeEndpoints, enqueueDelivery, newEventId } from "@/lib/support/events";

const UPDATES: HistoryAction[] = [
  ...(["updated", "assigned", "restored", "archived", "completed", "reopened", "cancelled"] as const),
  ...(["converted", "merged", "linked", "unlinked", "sent"] as const),
];

/** The event a change stands for, if webhooks are told about it. */
export function eventOf(type: string, action: HistoryAction): RecordEventType | null {
  if (!(RECORD_EVENT_KINDS as readonly string[]).includes(type)) return null;
  const kind = type as RecordEventKind;
  if (action === "created") return `${kind}.created`;
  if (action === "deleted" || action === "erased") return `${kind}.deleted`;
  return UPDATES.includes(action) ? `${kind}.updated` : null;
}

/** What is known when the change happens. The record itself is read when the event is first sent. */
export type PendingRecord = { pending: { kind: RecordEventKind; id: string; name: string; changed: string[] } };
export const isPending = (payload: unknown): payload is PendingRecord =>
  Boolean(payload && typeof payload === "object" && "pending" in payload);

/** The commit of the change comes first; then the job finds its row. */
const AFTER_COMMIT_MS = 2000;

/**
 * Called by `recordChange` inside its transaction. Writes one delivery for every webhook that asked for this event.
 * The answer is how many were written.
 */
export async function queueRecordEvent(
  tx: Tx,
  workspaceId: string,
  action: HistoryAction,
  subject: HistorySubject,
  changes: Changes,
  now = new Date(),
): Promise<number> {
  const type = eventOf(subject.type, action);
  if (!type) return 0;
  const endpoints = (await activeEndpoints(workspaceId, now.getTime())).filter(
    (endpoint) => endpoint.kind === "webhook" && endpoint.events.includes(type),
  );
  if (!endpoints.length) return 0;
  const eventId = newEventId();
  const payload: PendingRecord = {
    pending: { kind: subject.type as RecordEventKind, id: subject.id, name: subject.label, changed: Object.keys(changes) },
  };
  for (const endpoint of endpoints) {
    const delivery = await tx.supportEventDelivery.create({
      data: { workspaceId, endpointId: endpoint.id, eventId, eventType: type, payload: payload as Prisma.InputJsonValue },
    });
    // A queue that is down must not undo the change. The sweep in ./record-events sends what was left waiting.
    await enqueueDelivery({ workspaceId, deliveryId: delivery.id, delayMs: AFTER_COMMIT_MS }).catch(() => undefined);
  }
  return endpoints.length;
}
