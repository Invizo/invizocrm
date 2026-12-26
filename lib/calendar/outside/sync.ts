import { randomUUID } from "node:crypto";
import type { Event, EventCopy, OutsideAccount, OutsideCalendar } from "@prisma/client";
import { cancelIn, noticeOf, subject } from "@/lib/calendar/events";
import { guestsOf } from "@/lib/calendar/guests";
import { openAccount } from "@/lib/calendar/outside/accounts";
import {
  OutsideCalendarError,
  PROVIDER_NAMES,
  type CalendarClient,
  type Deps,
  type OutsideEvent,
  type OutsideTime,
  type OwnEvent,
  type Provider,
} from "@/lib/calendar/outside/providers";
import { lockAgents, scheduleOf } from "@/lib/calendar/schedule";
import { momentOf } from "@/lib/calendar/time";
import { workspaceDb, workspaceTx } from "@/lib/db";
import { diff, recordChange, SYSTEM_ACTOR, type Actor } from "@/lib/history/record";
import { notify } from "@/lib/records/notifications";
import { appAddress } from "@/lib/settings/address";

/**
 * Keeps one person's outside calendars and their events here in step. Each run reads the next months in full instead
 * of following a list of changes, so a missed change or a lost position can never leave a wrong time behind.
 */

const DAY = 86_400_000;
const AHEAD = 120 * DAY;
/** When more of our events than this are gone at once, a calendar was emptied, and nobody cancelled ten visits. */
const MOST_CANCELLED = 10;
const MOST_WRITES = 200;

type Calendar = OutsideCalendar & { account: OutsideAccount };
type Run = { workspaceId: string; userId: string; now: Date; actor: Actor };

const wordsOf = (event: Event): string =>
  JSON.stringify([event.startsAt.toISOString(), event.endsAt.toISOString(), event.name, event.place]);
const timesIn = (written: string | null): [number, number] | null => {
  if (!written) return null;
  const [from, to] = JSON.parse(written) as [string, string];
  return [Date.parse(from), Date.parse(to)];
};
const ownEvent = (event: Event, key: string): OwnEvent => ({
  ...{ key, title: event.name, place: event.place, startsAt: event.startsAt, endsAt: event.endsAt },
  note: appAddress(`/calendar?event=${event.id}`),
});
/** What both providers accept as an id of ours. */
const newKey = () => randomUUID().replaceAll("-", "");

export async function syncPerson(workspaceId: string, userId: string, deps: Deps & { now?: Date } = {}): Promise<void> {
  const now = deps.now ?? new Date();
  const db = workspaceDb(workspaceId);
  const member = await db.membership.findFirst({
    where: { userId, deactivatedAt: null },
    select: { user: { select: { name: true } } },
  });
  if (!member) return;
  const accounts = await db.outsideAccount.findMany({
    where: { workspaceId, userId, calendar: true, brokenAt: null },
    include: { calendars: true },
  });
  const run: Run = { workspaceId, userId, now, actor: SYSTEM_ACTOR };
  const clients = new Map<string, { calendar: Calendar; client: CalendarClient }>();
  for (const { calendars, ...account } of accounts) {
    const client = openAccount(account, deps);
    for (const calendar of calendars) clients.set(calendar.id, { calendar: { ...calendar, account }, client });
  }
  await clearOldCopies(run, clients);
  for (const { calendar, client } of clients.values()) {
    if (!calendar.blocks && !calendar.target) continue;
    try {
      const listed = await client.events(calendar.outsideId, new Date(+now - DAY), new Date(+now + AHEAD));
      if (calendar.target) {
        const name = `${member.user.name}, ${PROVIDER_NAMES[calendar.account.provider as Provider]}`;
        await syncOwn({ ...run, actor: { ...SYSTEM_ACTOR, name } }, calendar, client, listed);
      }
      if (calendar.blocks) await saveBusy(run, calendar, listed);
      await db.outsideCalendar.updateMany({
        where: { id: calendar.id },
        data: { checkedAt: now, error: null, failingSince: null },
      });
    } catch (error) {
      if (!(error instanceof OutsideCalendarError)) throw error;
      if (await noteFailure(run, calendar, error)) break;
    }
  }
}

/** True when the whole account is out, so that its other calendars are not asked either. */
async function noteFailure(run: Run, calendar: Calendar, error: OutsideCalendarError): Promise<boolean> {
  const { workspaceId, userId, now } = run;
  const { account } = calendar;
  return workspaceTx(workspaceId, async (db) => {
    await db.outsideCalendar.updateMany({
      where: { id: calendar.id },
      data: { error: error.message, failingSince: calendar.failingSince ?? now },
    });
    if (error.kind !== "access") return false;
    const { count } = await db.outsideAccount.updateMany({
      where: { id: account.id, brokenAt: null },
      data: { brokenAt: now, brokenReason: error.message },
    });
    if (count)
      await notify(db, workspaceId, SYSTEM_ACTOR, [userId], "connection_failed", {
        ...{ recordType: "calendars", recordId: account.id, label: account.address },
      });
    return true;
  });
}

/** Takes our events out of a calendar that no longer receives them. */
async function clearOldCopies(run: Run, clients: Map<string, { calendar: Calendar; client: CalendarClient }>): Promise<void> {
  const db = workspaceDb(run.workspaceId);
  const copies = await db.eventCopy.findMany({ where: { workspaceId: run.workspaceId, userId: run.userId } });
  for (const copy of copies) {
    const known = clients.get(copy.calendarId);
    if (!known || known.calendar.target) continue;
    try {
      if (copy.outsideId) await known.client.remove(known.calendar.outsideId, copy.outsideId);
      await db.eventCopy.deleteMany({ where: { id: copy.id } });
    } catch (error) {
      if (!(error instanceof OutsideCalendarError)) throw error;
      if (await noteFailure(run, known.calendar, error)) return;
    }
  }
}

async function saveBusy(run: Run, calendar: Calendar, listed: OutsideEvent[]): Promise<void> {
  const { workspaceId, userId } = run;
  await workspaceTx(workspaceId, async (db) => {
    const { timeZone } = await scheduleOf(db, userId);
    const at = (time: OutsideTime) => ("at" in time ? time.at : momentOf(time.day, 0, timeZone));
    const copies = await db.eventCopy.findMany({ where: { calendarId: calendar.id }, select: { outsideId: true } });
    const ours = new Set(copies.map((copy) => copy.outsideId));
    // The person may have switched it off, or disconnected, while we were reading.
    if (!(await db.outsideCalendar.count({ where: { id: calendar.id, blocks: true } }))) return;
    await db.busyTime.deleteMany({ where: { calendarId: calendar.id } });
    await db.busyTime.createMany({
      data: listed
        .filter((event) => event.busy && !event.ours && !ours.has(event.id))
        .map((event) => ({
          ...{ workspaceId, userId, calendarId: calendar.id, outsideId: event.id },
          ...{ startsAt: at(event.start), endsAt: at(event.end) },
        }))
        .filter((row) => row.endsAt > row.startsAt),
      skipDuplicates: true,
    });
  });
}

// ------------------------------------------------------------------------------------------------ Our events

async function syncOwn(run: Run, calendar: Calendar, client: CalendarClient, listed: OutsideEvent[]): Promise<void> {
  const { workspaceId, userId, now } = run;
  const db = workspaceDb(workspaceId);
  const copies = await db.eventCopy.findMany({ where: { workspaceId, userId, calendarId: calendar.id } });
  const wanted = await db.event.findMany({
    where: {
      // An event from an import is most likely in that calendar already.
      ...{ workspaceId, status: "PLANNED", agentIds: { has: userId }, source: { not: "import" } },
      ...{ endsAt: { gt: now }, startsAt: { lt: new Date(+now + AHEAD) } },
    },
    orderBy: { startsAt: "asc" },
  });
  const linked = await db.event.findMany({ where: { workspaceId, id: { in: copies.map((copy) => copy.eventId) } } });
  const events = new Map([...linked, ...wanted].map((event) => [event.id, event]));
  const seen = new Map(listed.map((event) => [event.id, event]));
  let writes = 0;

  const write = async (event: Event, copy: EventCopy | null) => {
    if (writes++ >= MOST_WRITES) return;
    // The row is there before the event outside is, so that a lost answer is found again by its key.
    const row =
      copy ??
      (await db.eventCopy.create({
        data: { id: newKey(), workspaceId, eventId: event.id, userId, calendarId: calendar.id },
      }));
    try {
      const own = ownEvent(event, row.id);
      const saved = row.outsideId
        ? await client.update(calendar.outsideId, row.outsideId, row.version, own)
        : await client.create(calendar.outsideId, own);
      await db.eventCopy.updateMany({
        where: { id: row.id },
        data: { outsideId: saved.id, version: saved.version, written: wordsOf(event), error: null },
      });
    } catch (error) {
      if (!(error instanceof OutsideCalendarError) || error.kind === "access" || error.kind === "down") throw error;
      // Changed or gone since we read it: the next run sees what is there now.
      await db.eventCopy.updateMany({ where: { id: row.id }, data: { error: error.message } });
      if (error.kind === "refused") throw error;
    }
  };

  const gone: { event: Event; copy: EventCopy }[] = [];
  for (const copy of copies) {
    const event = events.get(copy.eventId);
    if (!event || event.status === "CANCELLED" || !event.agentIds.includes(userId)) {
      if (copy.outsideId) await client.remove(calendar.outsideId, copy.outsideId);
      // The question whether the guests know stays until somebody answers it.
      if (event && copy.movedAt && event.endsAt > now)
        await db.eventCopy.updateMany({ where: { id: copy.id }, data: { outsideId: null, version: null } });
      else await db.eventCopy.deleteMany({ where: { id: copy.id } });
      continue;
    }
    if (event.status !== "PLANNED" || event.endsAt <= now) continue;
    if (!copy.outsideId) {
      await write(event, copy);
      continue;
    }
    const outside = seen.get(copy.outsideId) ?? (await client.event(calendar.outsideId, copy.outsideId));
    if (!outside) {
      gone.push({ event, copy });
      continue;
    }
    await compare(run, event, copy, outside, () => write(event, { ...copy, version: outside.version }));
  }

  for (const { event, copy } of gone) {
    // With several people an event goes ahead without one calendar, so it is written there again.
    const cancelled = gone.length <= MOST_CANCELLED && event.agentIds.length === 1 && (await cancelHere(run, event, copy));
    if (cancelled) continue;
    await db.eventCopy.deleteMany({ where: { id: copy.id } });
    await write(event, null);
  }
  const copied = new Set(copies.map((copy) => copy.eventId));
  for (const event of wanted) if (!copied.has(event.id)) await write(event, null);
}

/** Decides which side changed. When both did, the later change stays and the history names the other. */
async function compare(
  run: Run,
  event: Event,
  copy: EventCopy,
  outside: OutsideEvent,
  write: () => Promise<void>,
): Promise<void> {
  const db = workspaceDb(run.workspaceId);
  const before = timesIn(copy.written);
  const times = "at" in outside.start && "at" in outside.end ? ([outside.start.at, outside.end.at] as const) : null;
  const usable = times && times[1] > times[0] && +times[1] - +times[0] <= 7 * DAY;
  const movedThere =
    outside.version !== copy.version && Boolean(usable && before && (+times[0] !== before[0] || +times[1] !== before[1]));
  const movedHere = !before || +event.startsAt !== before[0] || +event.endsAt !== before[1];
  const same = usable && +times[0] === +event.startsAt && +times[1] === +event.endsAt;
  if (movedThere && !same && times) {
    if (!movedHere || outside.changedAt > event.timeSetAt) {
      if (await moveHere(run, event, copy, outside.version, times[0], times[1])) return;
      return;
    }
    await workspaceTx(run.workspaceId, (tx) =>
      recordChange(tx, run.workspaceId, run.actor, "updated", subject(event), {
        timeNotKept: { from: null, to: times[0].toISOString() },
      }),
    );
  }
  if (wordsOf(event) !== copy.written) await write();
  else if (outside.version !== copy.version)
    await db.eventCopy.updateMany({ where: { id: copy.id }, data: { version: outside.version } });
}

/** Moves the event here. The people in it are not told; the agent is asked about that first. */
async function moveHere(
  run: Run,
  event: Event,
  copy: EventCopy,
  version: string,
  startsAt: Date,
  endsAt: Date,
): Promise<boolean> {
  const { workspaceId, actor, now } = run;
  return workspaceTx(workspaceId, async (db) => {
    await lockAgents(db, workspaceId, event.agentIds);
    const { count } = await db.event.updateMany({
      where: { id: event.id, status: "PLANNED", startsAt: event.startsAt, endsAt: event.endsAt },
      data: { startsAt, endsAt, timeSetAt: now },
    });
    // Changed here in the meantime: the next run compares again.
    if (!count) return false;
    const after = await db.event.findFirstOrThrow({ where: { id: event.id } });
    await recordChange(db, workspaceId, actor, "updated", subject(after), diff(event, after, ["startsAt", "endsAt"]));
    await notify(db, workspaceId, actor, after.agentIds, "event_moved", noticeOf(after));
    await db.eventCopy.updateMany({
      where: { id: copy.id },
      data: { version, written: wordsOf(after), ...(guestsOf(after).length && endsAt > now && { movedAt: now }) },
    });
    return true;
  });
}

async function cancelHere(run: Run, event: Event, copy: EventCopy): Promise<boolean> {
  const { workspaceId, actor, now } = run;
  return workspaceTx(workspaceId, async (db) => {
    await lockAgents(db, workspaceId, event.agentIds);
    const current = await db.event.findFirst({ where: { id: event.id, status: "PLANNED" } });
    if (!current || +current.startsAt !== +event.startsAt) return false;
    await cancelIn(db, current, actor);
    if (guestsOf(current).length)
      await db.eventCopy.updateMany({ where: { id: copy.id }, data: { outsideId: null, version: null, movedAt: now } });
    else await db.eventCopy.deleteMany({ where: { id: copy.id } });
    return true;
  });
}
