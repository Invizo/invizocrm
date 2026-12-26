import type { CallbackRequest } from "@prisma/client";
import type { Tx } from "@/lib/db";
import { recordChange, type Actor } from "@/lib/history/record";
import { DEFINITIONS } from "@/lib/records/definitions";
import { covers, writeConsent } from "@/lib/records/consent";
import { notify } from "@/lib/records/notifications";

const WAITING = { doneAt: null, cancelledAt: null };

export type CallbackWish = {
  workspaceId: string;
  websiteId?: number | null;
  source: "chat" | "call";
  person: { type: "lead" | "contact"; id: string; name: string };
  /** International form. */
  phone: string;
  wanted?: string | null;
  reason?: string | null;
  consentText?: string | null;
  ticketId?: string | null;
  propertyId?: string | null;
  assignedToId: string | null;
  requestKey?: string;
};

/**
 * Notes that somebody wants to be called and gives the person who should call an open task. Someone who asks again
 * while they wait keeps their place in the line; what they add replaces what they said before.
 */
export async function askCallback(db: Tx, actor: Actor, wish: CallbackWish): Promise<{ id: string; again: boolean }> {
  const { workspaceId, person, phone, wanted = null, reason = null, consentText = null, assignedToId } = wish;
  // Two requests for one number at the same moment wait for each other.
  await db.$executeRaw`SELECT pg_advisory_xact_lock(hashtextextended(${`callback:${workspaceId}:${phone}`}, 0))`;
  const known = await db.callbackRequest.findFirst({
    where: { OR: [{ phone, ...WAITING }, ...(wish.requestKey ? [{ requestKey: wish.requestKey }] : [])] },
  });
  const notes = [wanted && `When: ${wanted}`, reason].filter(Boolean).join("\n") || null;
  if (known) {
    if (known.cancelledAt || known.doneAt || (!wanted && !reason)) return { id: known.id, again: true };
    await db.callbackRequest.update({
      where: { id: known.id },
      data: { wanted: wanted ?? known.wanted, reason: reason ?? known.reason },
    });
    if (known.taskId) await db.task.updateMany({ where: { id: known.taskId }, data: { notes } });
    return { id: known.id, again: true };
  }
  if (consentText) {
    const definition = DEFINITIONS[person.type === "lead" ? "leads" : "contacts"];
    const row = await db[person.type as "lead"].findFirstOrThrow({ where: { id: person.id } });
    await writeConsent(db, { workspaceId, actor }, definition, row, {
      ...{ channel: "CALL", allowed: true, source: wish.source === "chat" ? "Website chat" : "Phone call", wording: consentText },
    });
  }
  const member = assignedToId ? await db.membership.findFirst({ where: { userId: assignedToId } }) : null;
  const task = await db.task.create({
    data: {
      ...{ workspaceId, assignedToId, notes, kind: "call", name: `Call ${person.name} back`, dueAt: new Date() },
      ...{ recordType: person.type, recordId: person.id, teamIds: member?.defaultTeamId ? [member.defaultTeamId] : [] },
    },
  });
  const { id } = await db.callbackRequest.create({
    data: {
      ...{ workspaceId, phone, wanted, reason, consentText, assignedToId, taskId: task.id },
      ...{ websiteId: wish.websiteId, source: wish.source, name: person.name, requestKey: wish.requestKey },
      ...{ ticketId: wish.ticketId, propertyId: wish.propertyId, [`${person.type}Id`]: person.id },
    },
  });
  await recordChange(db, workspaceId, actor, "created", { type: "task", id: task.id, label: task.name });
  await notify(db, workspaceId, actor, [assignedToId], "assigned", {
    ...{ recordType: "task", recordId: task.id, label: task.name },
  });
  return { id, again: false };
}

/** Keeps a request in step with its call task. */
export async function settleCallback(db: Tx, taskId: string, doneAt: Date | null): Promise<void> {
  await db.callbackRequest.updateMany({ where: { taskId, cancelledAt: null }, data: { doneAt } });
}

/** Nobody calls this number again: people and the voice agent see it as blocked, and waiting requests end. */
export async function stopCalls(db: Tx, actor: Actor, workspaceId: string, phone: string): Promise<CallbackRequest[]> {
  await db.$executeRaw`SELECT pg_advisory_xact_lock(hashtextextended(${`callback:${workspaceId}:${phone}`}, 0))`;
  await db.blockedAddress.createMany({
    data: covers("CALL").map((channel) => ({ workspaceId, channel, value: phone })),
    skipDuplicates: true,
  });
  const waiting = await db.callbackRequest.findMany({ where: { phone, ...WAITING } });
  const ids = waiting.map((entry) => entry.id);
  await db.callbackRequest.updateMany({ where: { id: { in: ids } }, data: { cancelledAt: new Date() } });
  const tasks = await db.task.findMany({
    where: { id: { in: waiting.flatMap(({ taskId }) => (taskId ? [taskId] : [])) }, doneAt: null },
  });
  for (const task of tasks) {
    await db.task.update({ where: { id: task.id }, data: { doneAt: new Date(), notes: "They asked not to be called." } });
    await recordChange(db, workspaceId, actor, "completed", { type: "task", id: task.id, label: task.name });
  }
  return waiting;
}
