import type { ConsentChannel, MessageChannel, OutboxMessage, Prisma } from "@prisma/client";
import { systemDb, workspaceDb, workspaceTx } from "@/lib/db";
import { noteRefused, noteWorked } from "@/lib/integrations/health";
import { MailError, stopsAll } from "@/lib/mail/types";
import type { Deps } from "@/lib/calendar/outside/providers";
import { deliver, renderContent } from "@/lib/outbox/deliver";
import { packPayload, unpackPayload, wakeOutbox, type Payload } from "@/lib/outbox/queue";
import { quietUntil } from "@/lib/outbox/quiet-hours";
import { reasonOf } from "@/lib/operations/log";
import { sendingPaused } from "@/lib/operations/pause";
import { tellAdmins } from "@/lib/records/tell-admins";
import { mayContact } from "@/lib/records/consent";

const MINUTE = 60_000;
/** Growing pauses after "try again later"; after the last one the message counts as failed. */
const PAUSES = [0.5, 2, 10, 30, 60, 180, 360].map((minutes) => minutes * MINUTE);
/** How often a service that refuses everything is asked again. */
const HELD_FOR = 60 * MINUTE;
const STUCK_AFTER = 10 * MINUTE;
/** What a machine may send one person within a day. */
export const AUTOMATED_PER_DAY = 10;
const BATCH = 100;

const CONSENT: Record<MessageChannel, ConsentChannel> = { EMAIL: "EMAIL", SMS: "TEXT", WHATSAPP: "WHATSAPP" };
/** These recognize a repeated key, so a try with a lost answer can be repeated. */
const REPEATABLE = new Set(["tosend", "resend", "telnyx"]);

type Refusal = { status: "SKIPPED" | "QUEUED"; code: string; text: string; sendAfter?: Date };

/** Everything that may have changed since the message was written. */
async function refusalOf(row: OutboxMessage, now: Date): Promise<Refusal | null> {
  if (row.validUntil && row.validUntil <= now)
    return { status: "SKIPPED", code: "too_late", text: "The time for this message had passed." };
  return workspaceTx(row.workspaceId, async (db) => {
    if (row.personal && !(await mayContact(db, CONSENT[row.channel], row.toAddress)))
      return { status: "SKIPPED", code: "no_consent", text: "This person does not want to be contacted this way." };
    if (row.channel === "EMAIL") {
      const where = { channel: "EMAIL" as const, value: row.toAddress, reason: { in: ["bounced", "complaint"] } };
      const block = await db.blockedAddress.findFirst({ where });
      if (block)
        return {
          ...{ status: "SKIPPED", code: block.reason },
          text: block.reason === "bounced" ? "This address does not exist." : "This person marked an email as spam.",
        };
    }
    if (!row.quiet) return null;
    const workspace = await db.workspace.findFirstOrThrow({ select: { quietFrom: true, quietTo: true, timeZone: true } });
    const until = quietUntil(now, workspace);
    if (until) return { status: "QUEUED", code: "quiet_hours", text: "Waits for the end of the quiet hours.", sendAfter: until };
    const sent = await db.outboxMessage.count({
      where: {
        ...{ toAddress: row.toAddress, quiet: true, sentAt: { gt: new Date(now.getTime() - 1440 * MINUTE) } },
        id: { not: row.id },
      },
    });
    return sent >= AUTOMATED_PER_DAY
      ? {
          status: "SKIPPED",
          code: "too_many",
          text: `This person already got ${AUTOMATED_PER_DAY} automated messages within a day.`,
        }
      : null;
  });
}

/** Messages that share a way out: when it refuses one, it refuses all of them. */
const sameWay = (row: OutboxMessage): Prisma.OutboxMessageWhereInput => ({ channel: row.channel, mailboxId: row.mailboxId });
export const healthName = (row: Pick<OutboxMessage, "channel" | "mailboxId">) =>
  row.mailboxId ? `mailbox:${row.mailboxId}` : row.channel === "EMAIL" ? "email" : "telnyx";

const UNCERTAIN = "The connection broke while this was being sent. Look into the sent folder before you send it again.";

/** Some messages have something to put right once their outcome is known. */
async function settle(row: OutboxMessage, sent: boolean, reason = ""): Promise<void> {
  if (row.mailboxId) {
    const { settleLetter } = await import("@/lib/mailbox/send");
    return settleLetter(row, sent, reason);
  }
  if (row.purpose !== "away" || !row.ticketId) return;
  await workspaceDb(row.workspaceId).supportTicket.updateMany({
    where: { id: row.ticketId, awayEmailState: "WAITING" },
    data: { awayEmailState: sent ? "SENT" : "FAILED" },
  });
}

/** Sends one claimed message and writes down what came of it. False when its way out is closed for now. */
async function sendOne(row: OutboxMessage, now: Date, deps: Deps): Promise<boolean> {
  const db = workspaceDb(row.workspaceId);
  const save = (data: Prisma.OutboxMessageUncheckedUpdateManyInput) =>
    db.outboxMessage.updateMany({ where: { id: row.id, status: "SENDING" }, data: { claimedAt: null, ...data } });

  const refusal = await refusalOf(row, now);
  if (refusal) {
    const { status, code, text, sendAfter } = refusal;
    await save({ status, errorCode: code, error: text, ...(status === "SKIPPED" ? { payload: null } : { sendAfter }) });
    if (status === "SKIPPED") await settle(row, false, text);
    return true;
  }
  let payload: Payload | undefined;
  try {
    if (!row.payload) throw new MailError("message", "The text of this message was already deleted.");
    payload = unpackPayload(row.id, row.payload);
    const { content, round } = payload;
    const rendered = payload.rendered ?? (await renderContent(row.workspaceId, content));
    if (!payload.rendered && rendered !== content) await keepRendered(row, { content, rendered, round });
    const sent = await deliver(row, rendered, round ? `${row.id}-${round}` : row.id, deps);
    await save({
      ...{ status: "SENT", sentAt: new Date(), attempts: row.attempts + 1 },
      ...{ service: sent.service, providerId: sent.providerId, payload: null, errorCode: null, error: null },
    });
    await Promise.all([noteWorked(row.workspaceId, healthName(row)), settle(row, true)]);
    const { count } = await db.outboxMessage.updateMany({
      where: { ...sameWay(row), status: "HELD" },
      data: { status: "QUEUED", sendAfter: now, errorCode: null, error: null },
    });
    if (count) wakeOutbox(row.workspaceId, 1000);
    return true;
  } catch (error) {
    if (!(error instanceof MailError)) console.error(`[outbox] message ${row.id} could not be sent: ${reasonOf(error)}`);
    const problem =
      error instanceof MailError ? error : new MailError("busy", "This did not work on our side. It is tried again.");
    const about = { errorCode: problem.kind, error: problem.message.slice(0, 500), attempts: row.attempts + 1 };
    if (stopsAll(problem.kind)) {
      const already = await db.outboxMessage.count({ where: { ...sameWay(row), status: "HELD" } });
      const held = { ...about, status: "HELD" as const, sendAfter: new Date(now.getTime() + HELD_FOR) };
      // Nothing was taken, so the property values may be read again next time.
      await save({ ...held, ...(payload && { payload: packPayload(row.id, { ...payload, rendered: undefined }) }) });
      await noteRefused(row.workspaceId, healthName(row), new Date(), about.error);
      if (!already && !(row.errorCode && stopsAll(row.errorCode as MailError["kind"])))
        await tellAdmins(row.workspaceId, "sending_stopped", { type: "outbox", id: row.channel, label: problem.message });
      return false;
    }
    if (problem.kind === "unknown") {
      await save({ ...about, status: "UNKNOWN" });
      if (row.mailboxId) await settle(row, false, UNCERTAIN);
      return true;
    }
    const pause = problem.kind === "busy" ? PAUSES[row.attempts] : undefined;
    if (pause !== undefined) {
      const wait = Math.max(pause, (problem.retryAfterSeconds ?? 0) * 1000);
      await save({ ...about, status: "QUEUED", sendAfter: new Date(now.getTime() + wait) });
      wakeOutbox(row.workspaceId, wait + 1000);
      return true;
    }
    await save({ ...about, status: "FAILED" });
    await settle(row, false, about.error);
    // A person who writes from their own mailbox is told themself.
    if (!row.mailboxId)
      await tellAdmins(row.workspaceId, "sending_failed", { type: "outbox", id: "failed", label: about.error }, 1440);
    return true;
  }
}

const keepRendered = (row: OutboxMessage, payload: Payload) =>
  workspaceDb(row.workspaceId).outboxMessage.updateMany({
    where: { id: row.id, status: "SENDING" },
    data: { payload: packPayload(row.id, payload) },
  });

/** Sends what is due in one workspace. Each message is claimed first, so two workers never send the same one. */
export async function runOutbox(workspaceId: string, now = new Date(), deps: Deps = {}): Promise<number> {
  if (await sendingPaused(workspaceId)) return 0;
  const db = workspaceDb(workspaceId);
  const due = await db.outboxMessage.findMany({
    where: { status: { in: ["QUEUED", "HELD"] }, sendAfter: { lte: now } },
    orderBy: [{ sendAfter: "asc" }, { createdAt: "asc" }],
    take: BATCH,
  });
  const closed = new Map<string, Date>();
  for (const row of await db.outboxMessage.findMany({ where: { status: "HELD", sendAfter: { gt: now } } }))
    closed.set(healthName(row), row.sendAfter);
  let count = 0;
  for (const row of due) {
    const until = closed.get(healthName(row));
    if (until) {
      await db.outboxMessage.updateMany({
        where: { id: row.id, status: row.status },
        data: { status: "HELD", sendAfter: until, error: "Waits, because the service refused another message." },
      });
      continue;
    }
    const claimed = await db.outboxMessage.updateMany({
      where: { id: row.id, status: row.status, sendAfter: { lte: now } },
      data: { status: "SENDING", claimedAt: new Date() },
    });
    if (!claimed.count) continue;
    const open = await sendOne(row, new Date(), deps);
    if (!open) closed.set(healthName(row), new Date(now.getTime() + HELD_FOR));
    count += 1;
  }
  if (due.length === BATCH) wakeOutbox(workspaceId);
  return count;
}

/** The regular check: finds everything due, and messages a stopped worker left behind. */
export async function sweepOutbox(now = new Date()): Promise<number> {
  const db = systemDb();
  const stuck = await db.outboxMessage.findMany({
    where: { status: "SENDING", claimedAt: { lt: new Date(now.getTime() - STUCK_AFTER) } },
  });
  for (const row of stuck) {
    const { id, workspaceId, channel, mailboxId } = row;
    const service = await db.mailService.findFirst({ where: { workspaceId, active: true }, select: { kind: true } });
    const safe = channel !== "EMAIL" || (!mailboxId && REPEATABLE.has(service?.kind ?? "smtp"));
    await db.outboxMessage.updateMany({
      where: { id, status: "SENDING" },
      data: safe
        ? { status: "QUEUED", claimedAt: null, sendAfter: now }
        : {
            ...{ status: "UNKNOWN", claimedAt: null, errorCode: "unknown" },
            error: "The server stopped while this was being sent. It may have arrived.",
          },
    });
    if (mailboxId) await settle(row, false, UNCERTAIN);
  }
  const due = await db.outboxMessage.groupBy({
    by: ["workspaceId"],
    where: { status: { in: ["QUEUED", "HELD"] }, sendAfter: { lte: now } },
  });
  for (const { workspaceId } of due) wakeOutbox(workspaceId);
  return due.length;
}
