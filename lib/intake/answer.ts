import { goneLink } from "@/lib/auth/join";
import { hashToken, newToken } from "@/lib/auth/tokens";
import { bookIn, nextTimes, tellGuests } from "@/lib/calendar/events";
import { scheduleOf } from "@/lib/calendar/schedule";
import { systemDb, workspaceTx, type Tx } from "@/lib/db";
import { recordChange, type Actor } from "@/lib/history/record";
import { conflict } from "@/lib/http/errors";
import { formatDate } from "@/lib/i18n/format";
import { isolated, type Locale } from "@/lib/i18n/locales";
import { languagesOf, mailLanguage, wordsIn } from "@/lib/i18n/visitor-words";
import { queueMessage } from "@/lib/outbox/queue";
import { publicFacts } from "@/lib/properties/public";
import { isLive } from "@/lib/properties/rules";
import { mayContact } from "@/lib/records/consent";
import { appAddress } from "@/lib/settings/address";
import { fillText, usedFields, type MailBlock } from "@/lib/templates/blocks";
import { templateFacts } from "@/lib/templates/values";

export const ANSWER_SUBJECT = "Your enquiry about {property.name}";
export const ANSWER_TEXT =
  "Hello {contact.first_name},\n\nthank you for your enquiry about {property.name}. You can choose a time to see it right away. If you have questions first, just reply to this email.";
const DAY = 86_400_000;
const LINK_DAYS = 14;
/** Per address: somebody who asks about ten homes gets three answers, and the agents write the rest. */
const MOST_A_DAY = 3;
const ANSWERER: Actor = { kind: "SYSTEM", id: null, name: "First answer" };

/**
 * The answer that goes out within a minute of an enquiry, at night too: the person has just written. Only for a home
 * that is on the market and has an agent, only by email, and never to somebody who objected.
 */
export async function sendFirstAnswer(db: Tx, workspaceId: string, leadId: string, now = new Date()): Promise<boolean> {
  const box = await db.intakeBox.findFirst();
  if (!box?.answerOn) return false;
  const lead = await db.lead.findFirst({ where: { id: leadId } });
  if (!lead?.email || !lead.propertyId || !(await mayContact(db, "EMAIL", lead.email))) return false;
  // The name was typed by a stranger and the address may be someone else's: no web address travels in our email.
  if (/[/@:]|\.\p{L}{2,}/u.test(lead.name)) return false;
  const lately = {
    purpose: "first_answer",
    toAddress: lead.email.toLowerCase(),
    createdAt: { gt: new Date(now.getTime() - DAY) },
  };
  if ((await db.outboxMessage.count({ where: lately })) >= MOST_A_DAY) return false;
  const property = await db.property.findFirst({ where: { id: lead.propertyId } });
  const agentId = property?.assignedToId ?? lead.assignedToId;
  if (!property || !isLive(property.status) || !agentId) return false;
  if (!(await db.membership.findFirst({ where: { userId: agentId, deactivatedAt: null } }))) return false;
  const facts = await templateFacts(db, { type: "lead", id: leadId }, agentId);
  const lang = await mailLanguage(db, lead.language);
  const t = await wordsIn(lang, "visitor");
  // An agency that wrote its own answer gets exactly that, in every language.
  const field = { name: isolated(lang, "{contact.first_name}"), home: isolated(lang, "{property.name}") };
  const own = (value: string | null, usual: string) => (value && value !== usual ? value : null);
  const subject = fillText(own(box.answerSubject, ANSWER_SUBJECT) ?? t("answerSubject", field), facts.values);
  const text = fillText(own(box.answerText, ANSWER_TEXT) ?? t("answerText", field), facts.values);
  // A gap in an automatic message is worse than no message.
  if (usedFields([subject, text]).length) return false;
  const { timeZone } = await scheduleOf(db, agentId);
  const times = await nextTimes(db, agentId, now, now, undefined, 3);
  const { token, tokenHash } = newToken();
  const blocks: MailBlock[] = [{ type: "text", text }];
  if (times.length) {
    const said = times.map((time) =>
      formatDate(lang, time.toISOString(), {
        weekday: "long",
        day: "numeric",
        month: "long",
        hour: "numeric",
        minute: "2-digit",
        timeZone,
      }),
    );
    blocks.push(
      { type: "text", text: `${t("answerTimes")}\n${said.join("\n")}` },
      { type: "button", label: t("answerChoose"), url: appAddress(`/viewing?token=${token}`) },
    );
  }
  const { name: agency } = await db.workspace.findFirstOrThrow({ select: { name: true } });
  const sent = await queueMessage(db, workspaceId, {
    ...{ purpose: "first_answer", to: lead.email, subject, by: { id: null, name: ANSWERER.name } },
    content: {
      kind: "blocks",
      blocks,
      footer: t("mailSentBy", { agency }),
      lang,
      replyTo: facts.values["agent.email"] ?? undefined,
    },
    ...{ record: { type: "lead", id: leadId }, key: `first-answer:${leadId}`, validUntil: new Date(now.getTime() + DAY) },
  });
  if (!sent) return false;
  if (times.length)
    await db.bookingLink.create({
      data: { workspaceId, leadId, propertyId: property.id, tokenHash, expiresAt: new Date(now.getTime() + LINK_DAYS * DAY) },
    });
  await recordChange(
    db,
    workspaceId,
    ANSWERER,
    "emailed",
    { type: "lead", id: leadId, label: lead.name },
    { subject: { from: null, to: subject }, message: { from: null, to: text } },
  );
  return true;
}

// ------------------------------------------------------------------------------------------------ The page behind the link

export type ViewingChoice = {
  agency: string;
  /** What the agency offers, and what this person wrote in or booked in. */
  languages: string[];
  language: string | null;
  home: string;
  agent: string;
  timeZone: string;
  times: string[];
  /** Set once a time is booked. */
  bookedAt: string | null;
};

async function open<T>(token: string, work: (db: Tx, found: Awaited<ReturnType<typeof facts>>) => Promise<T>): Promise<T> {
  // The link carries no workspace, so it is looked up across all of them, by its hash only.
  const link = await systemDb().bookingLink.findUnique({ where: { tokenHash: hashToken(token) } });
  if (!link || link.expiresAt <= new Date()) throw goneLink();
  return workspaceTx(link.workspaceId, async (db) => work(db, await facts(db, link)));
}

async function facts(db: Tx, link: { id: string; workspaceId: string; leadId: string; propertyId: string }) {
  await db.$queryRaw`SELECT 1 FROM "BookingLink" WHERE "id" = ${link.id} FOR UPDATE`;
  const current = await db.bookingLink.findFirst({ where: { id: link.id } });
  const lead = await db.lead.findFirst({ where: { id: link.leadId, erasedAt: null } });
  const property = await db.property.findFirst({ where: { id: link.propertyId } });
  const agentId = property?.assignedToId ?? lead?.assignedToId;
  const agent = agentId
    ? await db.membership.findFirst({
        where: { userId: agentId, deactivatedAt: null },
        select: { userId: true, user: { select: { name: true } } },
      })
    : null;
  if (!current || !lead || !property || !agent) throw goneLink();
  const event = current.eventId ? await db.event.findFirst({ where: { id: current.eventId } }) : null;
  // A home that is off the market meanwhile takes no more viewings; a booked one still shows its time.
  if (!event && !isLive(property.status)) throw goneLink();
  return { link: current, lead, property, agent, event };
}

export const readChoice = (token: string): Promise<ViewingChoice> =>
  open(token, async (db, { lead, property, agent, event }) => {
    const { name: agency } = await db.workspace.findFirstOrThrow({ select: { name: true } });
    const { street, area, city } = publicFacts(property);
    const now = new Date();
    const { timeZone } = await scheduleOf(db, agent.userId);
    return {
      ...{ agency, languages: await languagesOf(db), language: event?.language ?? lead.language },
      home: [street, area, city].filter(Boolean).join(", "),
      agent: agent.user.name,
      timeZone: event?.timeZone ?? timeZone,
      times: event ? [] : (await nextTimes(db, agent.userId, now, now, undefined, 40)).map((time) => time.toISOString()),
      bookedAt: event?.startsAt.toISOString() ?? null,
    };
  });

/** One link books one viewing. Pressing twice gives the same one. */
export async function bookViewing(token: string, start: Date, language?: Locale): Promise<{ startsAt: string }> {
  const { event, fresh } = await open(token, async (db, { link, lead, property, agent, event }) => {
    if (event) return { event, fresh: false };
    const result = await bookIn(
      db,
      { kind: "VISITOR", id: null, name: lead.name },
      {
        ...{ workspaceId: link.workspaceId, agentId: agent.userId, start, propertyId: property.id, language },
        ...(lead.contactId ? { contactId: lead.contactId } : { leadId: lead.id }),
        ...{ source: "contact", requestKey: `viewing-link:${link.id}` },
      },
    );
    if (!result.booked)
      throw conflict("time_taken", "This time was just taken. Choose another one.", {
        times: result.times.map((time) => time.toISOString()),
      });
    await db.bookingLink.update({ where: { id: link.id }, data: { eventId: result.event.id } });
    return { event: result.event, fresh: true };
  });
  if (fresh) await tellGuests(event, "booked");
  return { startsAt: event.startsAt.toISOString() };
}
