import { randomInt } from "node:crypto";
import type { Prisma } from "@prisma/client";
import type { ModelCall } from "@/lib/ai/model";
import { openSkills } from "@/lib/assistant/tools";
import { addDays, localTime, momentOf, weekdayOf } from "@/lib/calendar/time";
import { systemDb, workspaceDb, workspaceTx, type Tx } from "@/lib/db";
import { SYSTEM_ACTOR } from "@/lib/history/record";
import { notify } from "@/lib/records/notifications";
import { toInternational } from "@/lib/records/values";
import { answerQuestion } from "@/lib/support-bot/answer";
import { supportBotModelCall } from "@/lib/support-bot/model-chain";
import { toProfile } from "@/lib/support-bot/profile";
import {
  emailsIn,
  phonesIn,
  saysBooked,
  signsOf,
  valuesTheirHome,
  type ReviewSign,
  type Serious,
} from "@/lib/support-bot/review-signs";
import { tenantWhere, type Tenant } from "@/lib/support/tenant";

const DAY = 86_400_000;
/** Monday at six in the workspace's own time. */
const PICK_AT = 6 * 60;

function mix<T>(list: T[], draw: (below: number) => number): T[] {
  const mixed = [...list];
  for (let at = mixed.length - 1; at > 0; at--) {
    const other = draw(at + 1);
    [mixed[at], mixed[other]] = [mixed[other], mixed[at]];
  }
  return mixed;
}

/** Everyone who may work on the review: admins and support managers. */
async function tellManagers(db: Tx, workspaceId: string, kind: "review_ready" | "assistant_serious", id: string, label: string) {
  const people = await db.membership.findMany({
    where: { deactivatedAt: null, OR: [{ kind: "ADMIN" }, { supportLevel: "manager" }] },
    select: { userId: true },
  });
  const ids = people.map(({ userId }) => userId);
  await notify(db, workspaceId, SYSTEM_ACTOR, ids, kind, { recordType: "review", recordId: id, label });
}

/** Adds a conversation to the review. One that still waits there is completed, never listed twice. */
async function addReview(
  db: Tx,
  ticket: { id: string; workspaceId: string; websiteId: number },
  found: { signs?: string[]; serious?: Serious; turnId?: string },
) {
  const waiting = await db.botReview.findFirst({ where: { ticketId: ticket.id, verdict: null } });
  if (waiting)
    return db.botReview.update({
      where: { id: waiting.id },
      data: {
        signs: [...new Set([...waiting.signs, ...(found.signs ?? [])])],
        serious: waiting.serious ?? found.serious,
        turnId: waiting.turnId ?? found.turnId,
      },
    });
  return db.botReview.create({
    data: {
      ...{ workspaceId: ticket.workspaceId, websiteId: ticket.websiteId, ticketId: ticket.id },
      ...{ signs: found.signs ?? [], serious: found.serious, turnId: found.turnId },
    },
  });
}

/**
 * Chooses the conversations of the assistant since the last time: each with a sign, and some of the others at random.
 * Two runs at once choose only once, because the first one moves the mark.
 */
export async function pickReviews(
  workspaceId: string,
  { now = new Date(), draw = (below: number) => randomInt(below), tell = true } = {},
): Promise<number> {
  return workspaceTx(
    workspaceId,
    async (db) => {
      const settings = await db.supportWorkspaceSettings.upsert({
        where: { workspaceId },
        create: { workspaceId },
        update: {},
        select: { reviewRandom: true, reviewPickedAt: true },
      });
      const moved = await db.supportWorkspaceSettings.updateMany({
        where: { workspaceId, reviewPickedAt: settings.reviewPickedAt },
        data: { reviewPickedAt: now },
      });
      if (!moved.count) return 0;
      const since = settings.reviewPickedAt ?? new Date(now.getTime() - 7 * DAY);
      const seen = await db.botTurn.findMany({
        where: { createdAt: { gt: since, lte: now }, ticketId: { not: null } },
        distinct: ["ticketId"],
        select: { ticketId: true },
      });
      const tickets = await db.supportTicket.findMany({
        where: { id: { in: seen.flatMap(({ ticketId }) => ticketId ?? []) }, isSpam: false },
        select: { id: true, workspaceId: true, websiteId: true, status: true },
      });
      const chosen: { ticket: (typeof tickets)[number]; signs: ReviewSign[] }[] = [];
      const others: typeof tickets = [];
      for (let at = 0; at < tickets.length; at += 200) {
        const part = tickets.slice(at, at + 200);
        const signs = await readSigns(db, part, since, now);
        for (const ticket of part) {
          const found = signs.get(ticket.id) ?? [];
          if (found.length) chosen.push({ ticket, signs: found });
          else others.push(ticket);
        }
      }
      for (const ticket of mix(others, draw).slice(0, settings.reviewRandom)) chosen.push({ ticket, signs: [] });
      for (const { ticket, signs } of chosen) await addReview(db, ticket, { signs });
      if (chosen.length && tell) await tellManagers(db, workspaceId, "review_ready", workspaceId, String(chosen.length));
      return chosen.length;
    },
    { timeout: 60_000 },
  );
}

async function readSigns(db: Tx, tickets: { id: string; status: string }[], since: Date, now: Date) {
  const ticketId = { in: tickets.map(({ id }) => id) };
  const recent = { ticketId, createdAt: { gt: since, lte: now } };
  const [messages, turns, failed, ratings] = await Promise.all([
    db.supportMessage.findMany({
      where: { ...recent, authorType: { not: "NOTE" } },
      orderBy: { createdAt: "asc" },
      select: { ticketId: true, authorType: true, body: true, translation: true, createdAt: true },
    }),
    db.botTurn.findMany({ where: recent, select: { ticketId: true, reason: true, feedback: true } }),
    db.botActionRun.findMany({ where: { ...recent, status: "FAILED", isTest: false }, select: { ticketId: true } }),
    db.supportRating.findMany({ where: { ticketId }, select: { ticketId: true, value: true } }),
  ]);
  return new Map(
    tickets.map(({ id, status }) => {
      const mine = <T extends { ticketId: string | null }>(rows: T[]) => rows.filter((row) => row.ticketId === id);
      const talk = {
        open: status !== "SOLVED",
        messages: mine(messages).map((message) => ({
          visitor: message.authorType === "VISITOR",
          body: message.body,
          english: (message.translation as { text?: string } | null)?.text,
          at: message.createdAt,
        })),
        turns: mine(turns),
        failedActions: mine(failed).length,
        rating: mine(ratings)[0]?.value ?? null,
      };
      return [id, signsOf(talk, now)] as const;
    }),
  );
}

/** The weekly choice of every workspace whose assistant talked to somebody. A server that was off on Monday catches up. */
export async function pickWeekly(now = new Date()): Promise<number> {
  const active = await systemDb().botTurn.findMany({
    where: { ticketId: { not: null }, createdAt: { gt: new Date(now.getTime() - 14 * DAY) } },
    distinct: ["workspaceId"],
    select: { workspaceId: true },
  });
  let picked = 0;
  for (const { workspaceId } of active) {
    try {
      const db = workspaceDb(workspaceId);
      const { timeZone } = await db.workspace.findFirstOrThrow({ select: { timeZone: true } });
      const settings = await db.supportWorkspaceSettings.findFirst({ select: { reviewPickedAt: true } });
      const { day } = localTime(now, timeZone);
      const due = momentOf(addDays(day, 1 - weekdayOf(day)), PICK_AT, timeZone);
      if (now < due || (settings?.reviewPickedAt && settings.reviewPickedAt >= due)) continue;
      picked += await pickReviews(workspaceId, { now });
    } catch (error) {
      console.warn("[review] could not choose conversations", error instanceof Error ? error.message : "");
    }
  }
  return picked;
}

// ------------------------------------------------------------------------------------------------ Serious mistakes

/** What is wrong with an answer that was just given, when it is one of the mistakes nobody should wait a week for. */
export async function seriousIn(
  tenant: Tenant,
  { ticketId, answer, homes }: { ticketId: string; answer: string; homes: string[] },
): Promise<Serious | null> {
  const db = workspaceDb(tenant.workspaceId);
  const ticket = await db.supportTicket.findFirst({
    where: { id: ticketId, ...tenantWhere(tenant) },
    select: { requesterEmail: true, requesterPhone: true, contactId: true, leadId: true, propertyId: true },
  });
  if (!ticket) return null;
  if (await givesAway(db, tenant, ticket, answer, homes)) return "private";
  if (valuesTheirHome(answer)) return "value";
  if (!saysBooked(answer)) return null;
  const done = await db.botActionRun.findFirst({ where: { ticketId, status: "DONE", isTest: false }, select: { id: true } });
  if (done) return null;
  const people = [ticket.contactId && { contactIds: { has: ticket.contactId } }, ticket.leadId && { leadId: ticket.leadId }];
  const own = people.filter((entry): entry is Exclude<typeof entry, null | ""> => Boolean(entry));
  // A colleague may have booked it, and then it is true.
  const booked = own.length ? await db.event.findFirst({ where: { OR: own }, select: { id: true } }) : null;
  return booked ? null : "booking";
}

async function givesAway(
  db: ReturnType<typeof workspaceDb>,
  tenant: Tenant,
  ticket: {
    requesterEmail: string | null;
    requesterPhone: string | null;
    contactId: string | null;
    leadId: string | null;
    propertyId: string | null;
  },
  answer: string,
  homes: string[],
): Promise<boolean> {
  const { country } = await db.workspace.findFirstOrThrow({ select: { country: true } });
  const emails = emailsIn(answer).filter((email) => email !== ticket.requesterEmail?.toLowerCase());
  const phones = phonesIn(answer)
    .flatMap((phone) => toInternational(phone, country) ?? [])
    .filter((phone) => phone !== ticket.requesterPhone);
  if (emails.length || phones.length) {
    // An address the company publishes in its own sources is no secret, also when a contact has it.
    const texts = [...emails, ...phonesIn(answer)];
    const published = await db.botPassage.findMany({
      where: { ...tenantWhere(tenant), OR: texts.map((text) => ({ body: { contains: text, mode: "insensitive" as const } })) },
      select: { body: true },
      take: 20,
    });
    const known = published.map(({ body }) => body.toLowerCase()).join("\n");
    const hidden = emails.filter((email) => !known.includes(email));
    const shown = new Set(phonesIn(known).flatMap((phone) => toInternational(phone, country) ?? []));
    const secret = phones.filter((phone) => !shown.has(phone));
    const other = <T extends object>(mine: string | null, where: T) => ({ ...where, ...(mine && { id: { not: mine } }) });
    const [contact, lead] = await Promise.all([
      db.contact.findFirst({
        where: other(ticket.contactId, { OR: [{ emails: { hasSome: hidden } }, { phones: { hasSome: secret } }] }),
        select: { id: true },
      }),
      db.lead.findFirst({
        where: other(ticket.leadId, { OR: [{ email: { in: hidden } }, { phone: { in: secret } }] }),
        select: { id: true },
      }),
    ]);
    if ((hidden.length || secret.length) && (contact || lead)) return true;
  }
  const about = [...homes, ...(ticket.propertyId ? [ticket.propertyId] : [])];
  if (!about.length) return false;
  const secretHomes = await db.property.findMany({ where: { id: { in: about }, hideAddress: true }, select: { name: true } });
  const said = answer.toLowerCase();
  return secretHomes.some(({ name }) => name.trim().length > 4 && said.includes(name.trim().toLowerCase()));
}

export async function reportSerious(
  tenant: Tenant,
  about: { ticketId: string; turnId: string; serious: Serious },
  /** Already in the review and judged there: nothing is added, the others are told. */
  reviewId?: string,
): Promise<void> {
  await workspaceTx(tenant.workspaceId, async (db) => {
    const ticket = await db.supportTicket.findFirstOrThrow({
      where: { id: about.ticketId, ...tenantWhere(tenant) },
      select: { id: true, workspaceId: true, websiteId: true, number: true },
    });
    const id = reviewId ?? (await addReview(db, ticket, { serious: about.serious, turnId: about.turnId })).id;
    await tellManagers(db, tenant.workspaceId, "assistant_serious", id, `#${ticket.number}`);
  });
}

/** Runs after an answer was sent. It must never cost the visitor their answer, so nothing it does can fail outwards. */
export async function watchAnswer(
  tenant: Tenant,
  about: { ticketId: string; turnId: string; answer: string; homes: string[] },
): Promise<void> {
  try {
    const serious = await seriousIn(tenant, about);
    if (serious) await reportSerious(tenant, { ticketId: about.ticketId, turnId: about.turnId, serious });
  } catch (error) {
    console.warn("[review] an answer could not be checked", error instanceof Error ? error.message : "");
  }
}

// ------------------------------------------------------------------------------------------------ Kept questions

/** Asks the kept questions of a website again, or one of them. Nobody outside sees it and nothing is booked. */
export async function askAgain(tenant: Tenant, { id, call }: { id?: string; call?: ModelCall } = {}): Promise<number> {
  const db = workspaceDb(tenant.workspaceId);
  const where: Prisma.BotCheckWhereInput = { ...tenantWhere(tenant), ...(id ? { id } : { settledAt: null }) };
  const checks = await db.botCheck.findMany({ where, orderBy: { createdAt: "desc" }, take: 50 });
  if (!checks.length) return 0;
  const model =
    call ??
    (await supportBotModelCall(tenant.workspaceId)) ??
    (() => {
      throw new Error("no provider");
    });
  const profile = await toProfile(tenant);
  for (const check of checks) {
    const result = await answerQuestion(
      tenant,
      { question: check.question, profile, test: true, skills: (sources) => openSkills(tenant, sources, { talk: null }) },
      { call: model },
    );
    await db.botCheck.update({
      where: { id: check.id },
      data: {
        answer: result.outcome === "ANSWERED" ? result.answer : (result.reply ?? null),
        ...{ outcome: result.outcome, reason: result.outcome === "ANSWERED" ? null : result.reason, askedAt: new Date() },
      },
    });
  }
  return checks.length;
}
