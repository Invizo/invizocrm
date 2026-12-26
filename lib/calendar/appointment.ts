import type { Event } from "@prisma/client";
import { goneLink } from "@/lib/auth/join";
import { hashToken } from "@/lib/auth/tokens";
import { cancelIn, moveIn, nextTimes, tellGuests } from "@/lib/calendar/events";
import { isGuest, readGuest, shownToGuest, type Guest } from "@/lib/calendar/guests";
import { systemDb, workspaceTx, type Tx } from "@/lib/db";
import type { Actor } from "@/lib/history/record";
import { languagesOf } from "@/lib/i18n/visitor-words";
import { conflict } from "@/lib/http/errors";

/** What a contact or lead may see and do through the link in their email. Works until the event starts or is cancelled. */
async function open<T>(
  token: string,
  work: (db: Tx, event: Event, actor: Actor, language: string | null) => Promise<T>,
): Promise<T> {
  // The link carries no workspace, so it is looked up across all of them, by its hash only.
  const link = await systemDb().eventLink.findUnique({ where: { tokenHash: hashToken(token) } });
  if (!link) throw goneLink();
  return workspaceTx(link.workspaceId, async (db) => {
    const event = await db.event.findFirst({ where: { id: link.eventId } });
    const guest: Guest = link.contactId ? `contact:${link.contactId}` : `lead:${link.leadId}`;
    if (!event || event.status !== "PLANNED" || event.startsAt <= new Date() || !isGuest(event, guest)) throw goneLink();
    const person = await readGuest(db, event, guest);
    if (!person) throw goneLink();
    return work(db, event, { kind: "VISITOR", id: null, name: person.name }, event.language ?? person.language ?? null);
  });
}

export type Appointment = {
  agency: string;
  /** What the agency offers, and what this was booked in. */
  languages: string[];
  language: string | null;
  type: Event["type"];
  name: string;
  place: string | null;
  startsAt: string;
  timeZone: string;
  agents: string[];
  /** Other times that can be chosen. */
  times: string[];
};

export const readAppointment = (token: string): Promise<Appointment> =>
  open(token, async (db, planned, _, language) => {
    const event = await shownToGuest(db, planned);
    const { name: agency } = await db.workspace.findFirstOrThrow({ select: { name: true } });
    const members = await db.membership.findMany({
      where: { userId: { in: event.agentIds } },
      select: { user: { select: { name: true } } },
    });
    // Other times are as long as the visit itself.
    const minutes = Math.round((event.endsAt.getTime() - event.startsAt.getTime()) / 60_000);
    const times = event.agentIds.length
      ? await nextTimes(db, event.agentIds[0], new Date(), new Date(), event.id, 40, minutes)
      : [];
    return {
      ...{ agency, languages: await languagesOf(db), language, type: event.type },
      name: event.name,
      place: event.place,
      startsAt: event.startsAt.toISOString(),
      timeZone: event.timeZone,
      agents: members.map((member) => member.user.name),
      times: times.filter((time) => +time !== +event.startsAt).map((time) => time.toISOString()),
    };
  });

export async function cancelAppointment(token: string): Promise<void> {
  await tellGuests(await open(token, (db, event, actor) => cancelIn(db, event, actor)), "cancelled");
}

export async function moveAppointment(token: string, start: Date): Promise<void> {
  const event = await open(token, async (db, found, actor) => {
    const result = await moveIn(db, actor, found, start);
    if (!result.booked)
      throw conflict("time_taken", "This time was just taken. Choose another one.", {
        times: result.times.map((time) => time.toISOString()),
      });
    return result.event;
  });
  await tellGuests(event, "moved");
}
