import type { OutboxMessage, OutboxStatus, Prisma } from "@prisma/client";
import { z } from "zod";
import type { CrmContext } from "@/lib/access/context";
import { requireSettings } from "@/lib/access/require";
import { workspaceDb } from "@/lib/db";
import { packPayload, unpackPayload, wakeOutbox } from "@/lib/outbox/queue";

/** What an admin sees of the outbox: what waits, what stopped and why, and trying again or dropping it. */

type By = Pick<CrmContext, "workspaceId" | "access">;
const OPEN: OutboxStatus[] = ["QUEUED", "HELD", "SENDING", "FAILED", "UNKNOWN"];
/** Nothing is on its way, so an admin may decide. */
const STOPPED: OutboxStatus[] = ["HELD", "FAILED", "UNKNOWN"];
const SHOWN = 20;

/** One id, or everything that stopped for the same reason. */
export const outboxChoice = z.union([
  z.object({ id: z.string().min(1).max(60) }),
  z.object({
    channel: z.enum(["EMAIL", "SMS", "WHATSAPP"]),
    status: z.enum(["HELD", "FAILED", "UNKNOWN"]),
    error: z.string().max(500).nullable(),
  }),
]);
export const outboxAction = z.object({ choice: outboxChoice, action: z.enum(["retry", "drop"]) });

const whereOf = (workspaceId: string, choice: z.infer<typeof outboxChoice>): Prisma.OutboxMessageWhereInput =>
  "id" in choice ? { workspaceId, id: choice.id, status: { in: [...STOPPED, "QUEUED"] } } : { workspaceId, ...choice };

const viewOf = (row: OutboxMessage) => ({
  ...{ id: row.id, to: row.toAddress, purpose: row.purpose, attempts: row.attempts, by: row.byName },
  // What a colleague writes from their own mailbox stays between them and the reader.
  subject: row.mailboxId ? null : row.subject,
  ...{ sendAfter: row.sendAfter.toISOString(), createdAt: row.createdAt.toISOString() },
});

export async function listOutbox(by: By) {
  requireSettings(by, "jobs");
  const db = workspaceDb(by.workspaceId);
  const { workspaceId } = by;
  const counted = await db.outboxMessage.groupBy({
    by: ["status", "channel", "error"],
    where: { workspaceId, status: { in: OPEN } },
    _count: true,
  });
  const groups = await Promise.all(
    counted.map(async ({ status, channel, error, _count }) => {
      const where = { workspaceId, status, channel, error };
      const rows = await db.outboxMessage.findMany({ where, orderBy: { sendAfter: "asc" }, take: SHOWN });
      return { status, channel, error, count: _count, rows: rows.map(viewOf) };
    }),
  );
  const order = ["HELD", "FAILED", "UNKNOWN", "SENDING", "QUEUED"];
  const { sendingPausedAt } = await db.workspace.findUniqueOrThrow({
    where: { id: workspaceId },
    select: { sendingPausedAt: true },
  });
  const paused = { since: sendingPausedAt?.toISOString() ?? null, mayResume: by.access.admin };
  return { paused, groups: groups.sort((a, b) => order.indexOf(a.status) - order.indexOf(b.status) || b.count - a.count) };
}
export type OutboxGroup = Awaited<ReturnType<typeof listOutbox>>["groups"][number];

/**
 * Sends stopped messages again. A finished text keeps its key, so a service that already took it does not send it
 * twice. A text with property blocks is written again with today's values and is therefore a new message.
 */
export async function retryOutbox(by: By, choice: z.infer<typeof outboxChoice>): Promise<number> {
  requireSettings(by, "jobs");
  const db = workspaceDb(by.workspaceId);
  const rows = await db.outboxMessage.findMany({ where: { ...whereOf(by.workspaceId, choice), payload: { not: null } } });
  let count = 0;
  for (const row of rows) {
    const payload = unpackPayload(row.id, row.payload!);
    const fresh = payload.content.kind === "blocks" && row.status !== "UNKNOWN";
    const done = await db.outboxMessage.updateMany({
      where: { id: row.id, status: row.status },
      data: {
        ...{ status: "QUEUED", sendAfter: new Date(), attempts: 0, error: null, errorCode: null },
        ...(fresh && { payload: packPayload(row.id, { content: payload.content, round: payload.round + 1 }) }),
      },
    });
    count += done.count;
  }
  if (count) wakeOutbox(by.workspaceId);
  return count;
}

export async function dropOutbox(by: By, choice: z.infer<typeof outboxChoice>): Promise<number> {
  requireSettings(by, "jobs");
  const { count } = await workspaceDb(by.workspaceId).outboxMessage.updateMany({
    where: whereOf(by.workspaceId, choice),
    data: { status: "CANCELLED", payload: null },
  });
  return count;
}
