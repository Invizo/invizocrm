import type { Workspace } from "@prisma/client";
import type { CrmContext } from "@/lib/access/context";
import { systemDb, workspaceDb, workspaceTx, type Tx } from "@/lib/db";
import { deleteObjects } from "@/lib/files/storage";
import { recordChange, SYSTEM_ACTOR } from "@/lib/history/record";
import { conflict, forbidden } from "@/lib/http/errors";
import { reasonOf } from "@/lib/operations/log";
import { deleteWiped, ERASED_NAME, wipePeople } from "@/lib/records/erase";
import { emptyTickets, ERASED_SUBJECT } from "@/lib/support/erase";

/**
 * How long personal data stays without anything happening. Emptied records keep their dates and numbers, so
 * figures stay right. Without a period nothing is removed.
 */

export const PERIODS = [90, 180, 365, 730, 1095, 1825, 2555, 3650] as const;
/** What happened in the workspace is worth more than technical logs, so the change history stays at least a year. */
export const HISTORY_AT_LEAST = 365;
export type Periods = { leads: number | null; conversations: number | null; logs: number | null };
export type Affected = { leads: number; conversations: number; logs: number };
const DAY = 86_400_000;
const BATCH = 100;
const FINISHED = ["SENT", "DELIVERED", "FAILED", "UNKNOWN", "SKIPPED", "CANCELLED"] as const;

const periodsOf = (row: Pick<Workspace, "keepLeadsDays" | "keepConversationsDays" | "keepLogsDays">): Periods => ({
  ...{ leads: row.keepLeadsDays, conversations: row.keepConversationsDays, logs: row.keepLogsDays },
});
const before = (days: number, now: Date) => new Date(now.getTime() - days * DAY);

/** Leads nobody touched, wrote to or heard from since. One that became a contact belongs to that contact. */
const quietLeads = (db: Tx, cutoff: Date, limit: number) => db.$queryRaw<{ id: string }[]>`
  WITH due AS (SELECT (${cutoff}::timestamptz AT TIME ZONE 'UTC') AS at)
  SELECT l."id" FROM "Lead" l, due
  WHERE l."contactId" IS NULL AND l."erasedAt" IS NULL AND l."updatedAt" < due.at
    AND NOT EXISTS (SELECT 1 FROM "Note" n WHERE n."recordType" = 'lead' AND n."recordId" = l."id" AND n."createdAt" >= due.at)
    AND NOT EXISTS (SELECT 1 FROM "CallLog" c WHERE c."recordType" = 'lead' AND c."recordId" = l."id"
                    AND (c."startedAt" >= due.at OR c."updatedAt" >= due.at))
    AND NOT EXISTS (SELECT 1 FROM "Task" t WHERE t."recordType" = 'lead' AND t."recordId" = l."id"
                    AND (t."dueAt" >= due.at OR t."updatedAt" >= due.at))
    AND NOT EXISTS (SELECT 1 FROM "Event" e WHERE e."leadId" = l."id" AND (e."startsAt" >= due.at OR e."updatedAt" >= due.at))
    AND NOT EXISTS (SELECT 1 FROM "OutboxMessage" o WHERE o."recordType" = 'lead' AND o."recordId" = l."id" AND o."createdAt" >= due.at)
    AND NOT EXISTS (SELECT 1 FROM "SupportTicket" s WHERE s."lastActivityAt" >= due.at
                    AND (s."leadId" = l."id" OR lower(s."requesterEmail") = lower(l."email")))
  ORDER BY l."updatedAt" LIMIT ${limit}`;

const quietTickets = (cutoff: Date) => ({
  lastActivityAt: { lt: cutoff },
  NOT: { subject: ERASED_SUBJECT, requesterEmail: null, requesterName: null },
});

const logsBefore = (cutoff: Date) => ({
  outbox: { status: { in: [...FINISHED] }, createdAt: { lt: cutoff } },
  notifications: { createdAt: { lt: cutoff } },
  jobs: { failedAt: { lt: cutoff } },
  runs: { status: { not: "WAITING" }, createdAt: { lt: cutoff } },
});

/** How much would go now, for the page to say before anything is saved. */
export async function countAffected(workspaceId: string, periods: Periods, now = new Date()): Promise<Affected> {
  const db = workspaceDb(workspaceId);
  const { leads, conversations, logs } = periods;
  const count: Affected = { leads: 0, conversations: 0, logs: 0 };
  if (leads) count.leads = (await workspaceTx(workspaceId, (tx) => quietLeads(tx, before(leads, now), 1_000_000))).length;
  if (conversations) count.conversations = await db.supportTicket.count({ where: quietTickets(before(conversations, now)) });
  if (logs) {
    const where = logsBefore(before(logs, now));
    const history = { createdAt: { lt: before(Math.max(logs, HISTORY_AT_LEAST), now) } };
    const parts = await Promise.all([
      db.outboxMessage.count({ where: where.outbox }),
      db.notification.count({ where: where.notifications }),
      db.failedJob.count({ where: where.jobs }),
      db.ruleRun.count({ where: where.runs }),
      db.changeEntry.count({ where: history }),
    ]);
    count.logs = parts.reduce((sum, part) => sum + part, 0);
  }
  return count;
}

export async function readPeriods(workspaceId: string): Promise<Periods> {
  return periodsOf(await workspaceDb(workspaceId).workspace.findUniqueOrThrow({ where: { id: workspaceId } }));
}

/** `confirmed`: the person saw how much a shorter period removes and agreed. */
export async function savePeriods(by: CrmContext, next: Periods, confirmed: boolean): Promise<void> {
  if (!by.access.admin) throw forbidden();
  const now = await readPeriods(by.workspaceId);
  const kinds = ["leads", "conversations", "logs"] as const;
  const shorter = kinds.filter((kind) => next[kind] && (!now[kind] || next[kind] < now[kind]));
  if (shorter.length && !confirmed) {
    const affected = await countAffected(by.workspaceId, next);
    if (shorter.some((kind) => affected[kind])) throw conflict("confirm", "A shorter period removes data. Confirm it first.");
  }
  await workspaceTx(by.workspaceId, async (db) => {
    await db.workspace.update({
      where: { id: by.workspaceId },
      data: { keepLeadsDays: next.leads, keepConversationsDays: next.conversations, keepLogsDays: next.logs },
    });
    const changes = Object.fromEntries(
      kinds.filter((kind) => next[kind] !== now[kind]).map((kind) => [`keep_${kind}_days`, { from: now[kind], to: next[kind] }]),
    );
    const subject = { type: "workspace", id: by.workspaceId, label: "How long data is kept" };
    if (Object.keys(changes).length) await recordChange(db, by.workspaceId, by.actor, "settings", subject, changes);
  });
}

async function forgetLeads(workspaceId: string, country: string, cutoff: Date): Promise<number> {
  const stored = await workspaceTx(
    workspaceId,
    async (db) => {
      const ids = (await quietLeads(db, cutoff, BATCH)).map((row) => row.id);
      const leads = await db.lead.findMany({ where: { id: { in: ids } } });
      if (!leads.length) return null;
      // An address that a contact or another lead still uses belongs to them.
      const others = { id: { notIn: ids }, erasedAt: null };
      const emails = leads.flatMap((lead) => lead.email ?? []);
      const phones = leads.flatMap((lead) => lead.phone ?? []);
      const [people, contacts] = await Promise.all([
        db.lead.findMany({
          where: { ...others, OR: [{ email: { in: emails } }, { phone: { in: phones } }] },
          select: { email: true, phone: true },
        }),
        db.contact.findMany({
          where: { erasedAt: null, OR: [{ emails: { hasSome: emails } }, { phones: { hasSome: phones } }] },
          select: { emails: true, phones: true },
        }),
      ]);
      const used = new Set([
        ...people.flatMap((lead) => [lead.email, lead.phone]),
        ...contacts.flatMap((contact) => [...contact.emails, ...contact.phones]),
      ]);
      const wiped = await wipePeople(db, country, {
        contact: null,
        leads,
        subjects: ids.map((recordId) => ({ recordType: "lead", recordId })),
        emails: emails.filter((email) => !used.has(email)),
        phones: phones.filter((phone) => !used.has(phone)),
        before: cutoff,
      });
      for (const id of ids) await recordChange(db, workspaceId, SYSTEM_ACTOR, "erased", { type: "lead", id, label: ERASED_NAME });
      return { ...wiped, count: ids.length };
    },
    { timeout: 120_000 },
  );
  if (!stored) return 0;
  await deleteWiped(stored);
  return stored.count;
}

async function forgetConversations(workspaceId: string, cutoff: Date): Promise<number> {
  const done = await workspaceTx(
    workspaceId,
    async (db) => {
      const tickets = await db.supportTicket.findMany({
        where: quietTickets(cutoff),
        select: { id: true, websiteId: true, visitorKey: true, visitorId: true },
        orderBy: { lastActivityAt: "asc" },
        take: BATCH,
      });
      return { count: tickets.length, pictures: tickets.length ? await emptyTickets(db, tickets, true) : [] };
    },
    { timeout: 120_000 },
  );
  if (done.pictures.length) await deleteObjects("PRIVATE", done.pictures);
  return done.count;
}

async function forgetLogs(workspaceId: string, days: number, now: Date): Promise<number> {
  const where = logsBefore(before(days, now));
  const history = before(Math.max(days, HISTORY_AT_LEAST), now);
  return workspaceTx(
    workspaceId,
    async (db) => {
      const gone = [
        await db.outboxMessage.deleteMany({ where: where.outbox }),
        await db.notification.deleteMany({ where: where.notifications }),
        await db.failedJob.deleteMany({ where: where.jobs }),
        await db.ruleRun.deleteMany({ where: where.runs }),
      ];
      await db.$executeRaw`SELECT forget_history((${history}::timestamptz AT TIME ZONE 'UTC')::timestamp)`;
      return gone.reduce((sum, { count }) => sum + count, 0);
    },
    { timeout: 120_000 },
  );
}

/** Repeats until a round finds less than a full batch, with a limit so that one night cannot run into the day. */
async function rounds(work: () => Promise<number>): Promise<number> {
  let total = 0;
  for (let round = 0; round < 200; round++) {
    const count = await work();
    total += count;
    if (count < BATCH) break;
  }
  return total;
}

/** One workspace. Its log says how many, never who. */
export async function applyPeriods(workspaceId: string, now = new Date()): Promise<Affected> {
  const row = await workspaceDb(workspaceId).workspace.findUniqueOrThrow({ where: { id: workspaceId } });
  const { leads, conversations, logs } = periodsOf(row);
  return {
    leads: leads ? await rounds(() => forgetLeads(workspaceId, row.country, before(leads, now))) : 0,
    conversations: conversations ? await rounds(() => forgetConversations(workspaceId, before(conversations, now))) : 0,
    logs: logs ? await forgetLogs(workspaceId, logs, now) : 0,
  };
}

export async function runRetention(): Promise<void> {
  const due = await systemDb().workspace.findMany({
    where: { OR: [{ keepLeadsDays: { not: null } }, { keepConversationsDays: { not: null } }, { keepLogsDays: { not: null } }] },
    select: { id: true },
  });
  const failed: string[] = [];
  for (const { id } of due)
    await applyPeriods(id).catch((error) => {
      failed.push(id);
      console.error(`[retention] workspace ${id}: ${reasonOf(error)}`);
    });
  if (failed.length) throw new Error(`Old data could not be removed in ${failed.length} of ${due.length} workspaces.`);
}
