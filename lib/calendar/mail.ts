import type { Event } from "@prisma/client";
import { newToken } from "@/lib/auth/tokens";
import { guestsOf, isGuest, readGuest, shownToGuest, type Guest } from "@/lib/calendar/guests";
import { systemDb, workspaceTx, type Tx } from "@/lib/db";
import { SYSTEM_ACTOR } from "@/lib/history/record";
import { ApiError } from "@/lib/http/errors";
import { isolated } from "@/lib/i18n/locales";
import { eventName, mailLanguage, whenIn, wordsIn } from "@/lib/i18n/visitor-words";
import { mailBody } from "@/lib/mail/layout";
import { senderOf } from "@/lib/mail/send";
import { cancelWaiting, queueMail } from "@/lib/outbox/queue";
import { enqueue, type JobData } from "@/lib/queue/jobs";
import { mailPerson } from "@/lib/records/consent";
import { settings } from "@/lib/settings/env";

// ------------------------------------------------------------------------------------------------ Calendar file

const stampOf = (at: Date) => `${at.toISOString().replace(/[-:]/g, "").slice(0, 15)}Z`;
const escapeText = (text: string) => text.replace(/([\\;,])/g, "\\$1").replace(/\r?\n/g, "\\n");
/** Lines longer than 75 bytes continue on the next line, which starts with a space. */
function fold(line: string): string {
  const out: string[] = [];
  let part = "";
  for (const char of line) {
    if (Buffer.byteLength(part + char) > (out.length ? 74 : 75)) {
      out.push(part);
      part = "";
    }
    part += char;
  }
  return [...out, part].join("\r\n ");
}

/** The event as a calendar file (RFC 5545). A later file with the same UID replaces the earlier one. */
export function calendarFile(
  event: Pick<Event, "id" | "name" | "place" | "startsAt" | "endsAt" | "updatedAt" | "createdAt" | "status">,
  person: { organizer: string; address: string; attendee: string },
): string {
  const cancelled = event.status === "CANCELLED";
  return [
    "BEGIN:VCALENDAR",
    "VERSION:2.0",
    "PRODID:-//InvizoCRM//EN",
    `METHOD:${cancelled ? "CANCEL" : "REQUEST"}`,
    "BEGIN:VEVENT",
    `UID:${event.id}@${new URL(settings().APP_URL).hostname}`,
    `SEQUENCE:${Math.max(0, Math.floor((event.updatedAt.getTime() - event.createdAt.getTime()) / 1000))}`,
    `DTSTAMP:${stampOf(event.updatedAt)}`,
    `DTSTART:${stampOf(event.startsAt)}`,
    `DTEND:${stampOf(event.endsAt)}`,
    `SUMMARY:${escapeText(event.name)}`,
    ...(event.place ? [`LOCATION:${escapeText(event.place)}`] : []),
    `ORGANIZER;CN="${person.organizer.replace(/["\r\n]/g, "")}":mailto:${person.address}`,
    `ATTENDEE:mailto:${person.attendee}`,
    `STATUS:${cancelled ? "CANCELLED" : "CONFIRMED"}`,
    "END:VEVENT",
    "END:VCALENDAR",
    "",
  ]
    .map(fold)
    .join("\r\n");
}

// ------------------------------------------------------------------------------------------------ Messages

async function agentsOf(db: Tx, event: Event) {
  return db.membership.findMany({
    where: { userId: { in: event.agentIds }, deactivatedAt: null },
    select: { userId: true, phone: true, user: { select: { name: true, email: true } } },
  });
}

/** Sends one message about an event to one guest. Someone without an email, or who withdrew consent, gets none. */
async function mailGuest(
  db: Tx,
  planned: Event,
  guest: Guest,
  kind: JobData["event.mail"]["kind"] | "reminder",
): Promise<boolean> {
  const person = await readGuest(db, planned, guest);
  const to = person?.email;
  if (!to) return false;
  const shown = await shownToGuest(db, planned);
  // Everything this person reads is in the language they booked in; the calendar file too.
  const lang = await mailLanguage(db, planned.language, person.language);
  const t = await wordsIn(lang, "visitor");
  const kept = (value: string) => isolated(lang, value);
  const event = { ...shown, name: eventName(shown, t) };
  const when = whenIn(lang, event, t);
  const { name: agency } = await db.workspace.findFirstOrThrow({ select: { name: true } });
  const agents = await agentsOf(db, event);
  const names = agents.map(({ user, phone }) => (phone ? `${user.name} (${kept(phone)})` : user.name)).join(", ");
  const title = t(`mail_${kind}`, { what: kept(event.name) });
  // What still waits about this event says something that no longer holds.
  const about = `event:${event.id}:${guest}:`;
  await cancelWaiting(db, { key: { startsWith: about } });
  let action;
  if (kind !== "cancelled") {
    const { token, tokenHash } = newToken();
    const [type, id] = guest.split(":");
    await db.eventLink.create({
      data: { workspaceId: event.workspaceId, eventId: event.id, [type === "lead" ? "leadId" : "contactId"]: id, tokenHash },
    });
    action = { label: t("mailChange"), url: `${settings().APP_URL}/appointment?token=${token}` };
  }
  try {
    const [recordType, recordId] = guest.split(":");
    const mail = {
      to,
      subject: `${t(`mail_${kind}`, { what: t(`type_${event.type}`) })}: ${when}`,
      ...mailBody({
        title,
        paragraphs: [
          t("mailHello", { name: person.name }),
          t(kind === "cancelled" ? "mailCancelled" : "mailWhen", { when }),
          ...(event.place && kind !== "cancelled" ? [t("mailWhere", { place: kept(event.place) })] : []),
          ...(names ? [t("mailContact", { names })] : []),
        ],
        action,
        footer: t("mailSentBy", { agency }),
        ...{ lang, noButton: t("mailButton") },
      }),
      attachments:
        kind === "reminder"
          ? undefined
          : [
              {
                filename: "appointment.ics",
                content: calendarFile(event, {
                  organizer: agency,
                  address: (await senderOf(event.workspaceId)).email,
                  attendee: to,
                }),
                contentType: `text/calendar; charset=utf-8; method=${kind === "cancelled" ? "CANCEL" : "REQUEST"}`,
              },
            ],
    };
    await mailPerson(db, event.workspaceId, mail, {
      ...{ purpose: `event_${kind}`, by: { id: null, name: SYSTEM_ACTOR.name } },
      ...{ record: { type: recordType, id: recordId }, validUntil: kind === "reminder" ? event.startsAt : event.endsAt },
      key: `${about}${kind}:${kind === "reminder" ? event.startsAt.getTime() : event.updatedAt.getTime()}`,
    });
    return true;
  } catch (error) {
    // Consent was withdrawn. Anything else is tried again by the queue.
    if (error instanceof ApiError && error.status === 409) return false;
    throw error;
  }
}

export async function mailEvent({ workspaceId, eventId, guest, kind }: JobData["event.mail"]): Promise<boolean> {
  return workspaceTx(
    workspaceId,
    async (db) => {
      const event = await db.event.findFirst({ where: { id: eventId } });
      // Moved or cancelled in the meantime: the later message says what counts now.
      if (!event || (kind !== "cancelled" && event.status !== "PLANNED")) return false;
      const shown = kind === "cancelled" ? { ...event, status: "CANCELLED" as const } : event;
      return mailGuest(db, shown, guest, kind);
    },
    { timeout: 40_000 },
  );
}

// ------------------------------------------------------------------------------------------------ Reminders

/** Asks the agents once how a viewing went, on the day it ended. */
async function askForFeedback(db: ReturnType<typeof systemDb>, workspaceId: string, now: Date): Promise<void> {
  const over = await db.event.findMany({
    where: {
      workspaceId,
      type: "VIEWING",
      status: "PLANNED",
      endsAt: { lte: now, gt: new Date(now.getTime() - 86_400_000) },
      reminders: { none: { person: "feedback" } },
    },
  });
  for (const event of over) {
    const asked = { workspaceId, eventId: event.id, person: "feedback", minutes: 0, startsAt: event.startsAt };
    if (!(await db.eventReminder.createMany({ data: [asked], skipDuplicates: true })).count) continue;
    await db.notification.createMany({
      data: event.agentIds.map((userId) => ({
        ...{ workspaceId, userId, kind: "feedback_due", recordType: "event", recordId: event.id },
        ...{ recordLabel: event.name, byName: SYSTEM_ACTOR.name },
      })),
    });
  }
}

/**
 * Finds reminders that are due and writes each down before it is queued. The row is unique, so a second worker or a
 * repeated run cannot send it again. Returns how many were new.
 */
export async function remindDue(now = new Date()): Promise<number> {
  const db = systemDb();
  let count = 0;
  const workspaces = await db.workspace.findMany({ select: { id: true, remindAgents: true, remindContacts: true } });
  for (const { id: workspaceId, remindAgents, remindContacts } of workspaces) {
    await askForFeedback(db, workspaceId, now);
    const longest = Math.max(0, ...remindAgents, ...remindContacts);
    if (!longest) continue;
    const events = await db.event.findMany({
      where: { workspaceId, status: "PLANNED", startsAt: { gt: now, lte: new Date(now.getTime() + longest * 60_000) } },
    });
    for (const event of events) {
      const due = (minutes: number) => {
        const at = event.startsAt.getTime() - minutes * 60_000;
        // Booked or moved later than that: the confirmation already said it.
        return at <= now.getTime() && at > event.timeSetAt.getTime();
      };
      const people = [
        ...remindAgents.filter(due).flatMap((minutes) => event.agentIds.map((user) => ({ person: `user:${user}`, minutes }))),
        // Contacts of an event that came with an import never heard of this CRM.
        ...(event.source === "import" ? [] : remindContacts)
          .filter(due)
          .flatMap((minutes) => guestsOf(event).map((person) => ({ person, minutes }))),
      ];
      // After a pause of the worker several may be due at once. Only the latest is of use.
      const latest = new Map<string, number>();
      for (const { person, minutes } of people) latest.set(person, Math.min(minutes, latest.get(person) ?? Infinity));
      for (const [person, minutes] of latest) {
        const data = { workspaceId, eventId: event.id, person, minutes, startsAt: event.startsAt };
        const [created] = await db.eventReminder.createManyAndReturn({ data: [data], skipDuplicates: true });
        const earlier = await db.eventReminder.count({
          where: { eventId: event.id, person, startsAt: event.startsAt, minutes: { lt: minutes } },
        });
        if (!created || earlier) continue;
        await enqueue("event.reminder", { workspaceId, reminderId: created.id }, { jobId: `reminder-${created.id}` });
        count += 1;
      }
    }
  }
  return count;
}

export async function sendReminder(workspaceId: string, reminderId: string): Promise<boolean> {
  return workspaceTx(
    workspaceId,
    async (db) => {
      const reminder = await db.eventReminder.findFirst({ where: { id: reminderId }, include: { event: true } });
      if (!reminder) return false;
      const { event, person } = reminder;
      if (event.status !== "PLANNED" || +event.startsAt !== +reminder.startsAt || event.startsAt < new Date()) return false;
      if (isGuest(event, person)) return mailGuest(db, event, person, "reminder");
      const id = person.replace("user:", "");
      const agent = (await agentsOf(db, event)).find((entry) => entry.userId === id);
      if (!agent) return false;
      const guests = await Promise.all(guestsOf(event).map((guest) => readGuest(db, event, guest)));
      const when = whenIn("en", event, await wordsIn("en", "visitor"));
      const names = guests.flatMap((guest) => (guest ? [guest.name] : []));
      const mail = {
        to: agent.user.email,
        subject: `${event.name}: ${when}`,
        ...mailBody({
          title: event.name,
          paragraphs: [
            `When: ${when}.`,
            ...(event.place ? [`Where: ${event.place}.`] : []),
            ...(names.length ? [`With: ${names.join(", ")}.`] : []),
          ],
          action: { label: "Open event", url: `${settings().APP_URL}/calendar?event=${event.id}` },
          footer: `Sent by InvizoCRM at ${settings().APP_URL}`,
        }),
      };
      await queueMail(db, workspaceId, mail, {
        ...{ purpose: "event_reminder", personal: false, by: { id: null, name: SYSTEM_ACTOR.name } },
        ...{ key: `reminder:${reminder.id}`, validUntil: event.startsAt },
      });
      return true;
    },
    { timeout: 40_000 },
  );
}
