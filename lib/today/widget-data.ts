import { Prisma } from "@prisma/client";
import { z } from "zod";
import type { CrmContext } from "@/lib/access/context";
import { levelOf, permission, readableWhere } from "@/lib/access/permissions";
import { listEvents, type EventView } from "@/lib/calendar/events";
import { listTasks, type TaskView } from "@/lib/calendar/tasks";
import { addDays, localTime, momentOf, type Day } from "@/lib/calendar/time";
import { workspaceDb, workspaceTx } from "@/lib/db";
import { listOffers, type OfferRow } from "@/lib/deals/offers";
import { notFound } from "@/lib/http/errors";
import { coversOf, LIVE } from "@/lib/properties/rules";
import { mayContact } from "@/lib/records/consent";
import { readDealResults, type OpenDeal } from "@/lib/results/deals";
import { readEnquiries } from "@/lib/results/enquiries";
import { figuresOf } from "@/lib/results/figures";
import { assignedWithin, scopeOf, type Scope, type Viewer } from "@/lib/results/scope";
import { supportMember } from "@/lib/support/access";
import type { SupportPermissions } from "@/lib/support/permissions";
import { phonesOf, readWaiting, type Waiting } from "@/lib/today/today";
import { appOf, PROVIDERS } from "@/lib/calendar/outside/providers";
import { arrange, isFixed, isWidget, NAMES, type Arrangement, type Widget } from "@/lib/today/widgets";

const HOUR = 3_600_000;
const DAY = 24 * HOUR;
const EXPIRING = 48 * HOUR;
/** A home counts as new, and as unvisited, for this many days. */
const FORTNIGHT = 14;
const SHOWN = 5;
const WAITING_SHOWN = 100;

type Asker = Viewer & { context: CrmContext; support: SupportPermissions | null };

async function askerOf(context: CrmContext): Promise<Asker> {
  const support = (await supportMember(context))?.permissions ?? null;
  const { workspaceId, access, workspace } = context;
  return { workspaceId, access, workspace, chats: support?.viewWorkload ?? false, context, support };
}

/** A workspace that nobody wrote to yet. Example records are not enquiries. */
async function isNew(workspaceId: string): Promise<boolean> {
  return workspaceTx(workspaceId, async (db) => {
    const examples = await db.exampleRecord.findMany({ where: { recordType: "lead" }, select: { recordId: true } });
    const lead = await db.lead.findFirst({
      where: { id: { notIn: examples.map((entry) => entry.recordId) } },
      select: { id: true },
    });
    const wrote = { isSpam: false, messages: { some: { authorType: "VISITOR" as const } } };
    return !lead && !(await db.supportTicket.findFirst({ where: wrote, select: { id: true } }));
  });
}

/** What this person may put on their page. A widget they may not see is not offered either. */
async function allowedFor({ access, support, chats, workspaceId }: Asker): Promise<Widget[]> {
  const reads = (type: Parameters<typeof levelOf>[1]) => access.admin || levelOf(access, type, "read") !== "no";
  const rights: Record<Widget, boolean> = {
    setup: access.admin && (await isNew(workspaceId)),
    waiting: true,
    day: reads("event"),
    stuck: reads("deal"),
    week: reads("lead") || support !== null,
    tasks: reads("task"),
    bot: chats && Boolean(support?.editBot || support?.editBotSources),
    offers: reads("offer") && reads("deal"),
    match: reads("property") && reads("request"),
    // An agent's own shares are on the results page. This widget is about what the agency earns.
    cash: permission(access, "commission"),
    ahead: reads("event"),
    stale: reads("property"),
  };
  return NAMES.filter((name) => rights[name]);
}

export type TodayLayout = { arrangement: Arrangement; allowed: Widget[]; mayAddLead: boolean };

const mine = (context: CrmContext) => ({
  workspaceId_userId: { workspaceId: context.workspaceId, userId: context.access.userId },
});

export async function readLayout(context: CrmContext, mayAddLead: boolean): Promise<TodayLayout> {
  const [asker, row] = await Promise.all([
    askerOf(context),
    workspaceDb(context.workspaceId).membership.findUnique({ where: mine(context), select: { today: true } }),
  ]);
  return { arrangement: arrange(row?.today ?? null), allowed: await allowedFor(asker), mayAddLead };
}

const names = z.array(z.string().max(20)).max(30);
/** Null brings the standard layout back. */
export const layoutInput = z.object({ arrangement: z.object({ main: names, side: names }).nullable() });

export async function saveLayout(context: CrmContext, { arrangement }: z.infer<typeof layoutInput>): Promise<void> {
  await workspaceDb(context.workspaceId).membership.update({
    where: mine(context),
    data: { today: arrangement ? (arrange(arrangement) as Prisma.InputJsonValue) : Prisma.DbNull },
  });
}

// -------------------------------------------------------------------------------------------------- What they show

type Home = { id: string; name: string; area: string | null; photo: string | null };
type Photos = Record<string, string>;
export type Step = "import" | "hours" | "calendar" | "chat" | "invite";
export type Money = { currency: string; paid: number; owed: number; hope: number };

export type WidgetData = {
  setup: { steps: { id: Step; done: boolean }[]; website: number | null } | null;
  waiting: { people: Waiting[]; more: boolean; photos: Photos; last: { at: string; name: string } | null };
  day: {
    day: Day;
    events: EventView[];
    phones: Record<string, string>;
    photos: Photos;
    next: EventView | null;
    all: boolean;
    names: Record<string, string>;
  };
  stuck: { deals: OpenDeal[]; more: number; photos: Photos } | null;
  week: { days: { day: Day; assistant: number; team: number; none: number }[]; all: number; first: number } | null;
  tasks: { tasks: TaskView[]; more: number } | null;
  bot: {
    all: number;
    answered: number;
    viewings: number;
    website: number | null;
    unknown: { id: string; websiteId: number; website: string; question: string; count: number }[];
  } | null;
  offers: { offers: OfferRow[] } | null;
  match: { home: Home & { price: string | null; currency: string; purpose: string }; people: string[]; mailable: number } | null;
  cash: { month: string; sums: Money[] } | null;
  ahead: { days: { day: Day; count: number }[] } | null;
  stale: { homes: (Home & { days: number })[]; more: number } | null;
};

type Reader<N extends Widget> = (asker: Asker, scope: Scope, now: Date) => Promise<WidgetData[N]>;

const photosOf = (workspaceId: string, ids: (string | null | undefined)[]): Promise<Photos> =>
  workspaceTx(workspaceId, async (db) => Object.fromEntries(await coversOf(db, [...new Set(ids.filter((id) => id != null))])));

/** The events of the people in view, without the busy times nobody may look into. */
async function eventsOf(asker: Asker, scope: Scope, from: Date, to: Date): Promise<EventView[]> {
  const events = await listEvents(asker.context, { from, to });
  return events.filter((event) => event.open && (scope.all || event.agentIds.some((id) => scope.ids.includes(id))));
}

const lastWeek = async (asker: Asker, scope: Scope, now: Date) => {
  const today = localTime(now, asker.workspace.timeZone).day;
  const list = await readEnquiries(asker, scope, { from: addDays(today, -6), to: addDays(today, 1) });
  return { today, list };
};

const READERS: { [N in Widget]: Reader<N> } = {
  async setup({ workspaceId, access }) {
    return workspaceTx(workspaceId, async (db) => {
      const examples = await db.exampleRecord.findMany({ select: { recordId: true } });
      const real = { where: { id: { notIn: examples.map((entry) => entry.recordId) } }, select: { id: true } };
      const [contact, home, hours, seen, members, invited, website, calendar] = await Promise.all([
        db.contact.findFirst(real),
        db.property.findFirst(real),
        db.supportWorkspaceSettings.findFirst({ select: { id: true } }),
        db.supportVisitor.findFirst({ select: { id: true } }),
        db.membership.count({ where: { deactivatedAt: null } }),
        db.invitation.findFirst({ select: { id: true } }),
        db.website.findFirst({ where: { archivedAt: null }, orderBy: { id: "asc" }, select: { id: true } }),
        db.outsideAccount.count({ where: { userId: access.userId, calendar: true } }),
      ]);
      return {
        steps: [
          { id: "import", done: Boolean(contact || home) },
          { id: "hours", done: Boolean(hours) },
          // Only where the installation is set up for it.
          ...(PROVIDERS.some((provider) => appOf(provider)) ? [{ id: "calendar" as const, done: calendar > 0 }] : []),
          { id: "chat", done: Boolean(seen) },
          { id: "invite", done: members > 1 || Boolean(invited) },
        ],
        website: website?.id ?? null,
      };
    });
  },

  async waiting(asker, scope, now) {
    const { waiting, last } = await workspaceTx(asker.workspaceId, async (db) => {
      const { waiting } = await readWaiting(db, asker, now, scope);
      const last = waiting.length
        ? null
        : await db.supportMessage.findFirst({
            where: {
              authorType: "AGENT",
              ticket: { is: { isSpam: false, ...(scope.all ? {} : { assigneeId: { in: scope.ids } }) } },
            },
            orderBy: { createdAt: "desc" },
            select: { createdAt: true, ticket: { select: { requesterName: true } } },
          });
      return { waiting, last };
    });
    const people = waiting.slice(0, WAITING_SHOWN);
    return {
      people,
      more: waiting.length > WAITING_SHOWN,
      photos: await photosOf(
        asker.workspaceId,
        people.map((person) => person.propertyId),
      ),
      last: last?.ticket.requesterName ? { at: last.createdAt.toISOString(), name: last.ticket.requesterName } : null,
    };
  },

  async day(asker, scope, now) {
    const { timeZone } = asker.workspace;
    const { day } = localTime(now, timeZone);
    const ends = momentOf(addDays(day, 1), 0, timeZone);
    const events = await eventsOf(asker, scope, momentOf(day, 0, timeZone), ends);
    const next = events.length ? null : ((await eventsOf(asker, scope, ends, new Date(ends.getTime() + 60 * DAY)))[0] ?? null);
    const contacts = events.flatMap((event) => event.contacts.map((contact) => contact.id));
    return {
      ...{ day, events, next, all: scope.ids.length > 1 },
      phones: await phonesOf(asker.context, contacts),
      photos: await photosOf(
        asker.workspaceId,
        [...events, ...(next ? [next] : [])].map((event) => event.property?.id),
      ),
      names: Object.fromEntries(scope.people.map((person) => [person.id, person.name])),
    };
  },

  async stuck(asker, scope, now) {
    const { day } = localTime(now, asker.workspace.timeZone);
    const { open } = await readDealResults(asker, scope, { from: day, to: day }, now);
    const deals = open.filter((deal) => deal.stuck).sort((a, b) => (b.fee ?? 0) - (a.fee ?? 0) || b.days - a.days);
    if (!deals.length) return null;
    const shown = deals.slice(0, SHOWN);
    const photos = await photosOf(
      asker.workspaceId,
      shown.map((deal) => deal.propertyId),
    );
    return { deals: shown, more: deals.length - shown.length, photos };
  },

  async week(asker, scope, now) {
    const { today, list } = await lastWeek(asker, scope, now);
    const { written, byAssistant } = figuresOf(list);
    if (!written.length) return null;
    const { timeZone } = asker.workspace;
    const days = Array.from({ length: 7 }, (_, index) => {
      const day = addDays(today, index - 6);
      const ofDay = written.filter((entry) => localTime(new Date(entry.at), timeZone).day === day);
      const by = (who: string | null) => ofDay.filter((entry) => entry.by === who).length;
      return { day, assistant: by("assistant"), team: by("team"), none: by(null) };
    });
    return { days, all: written.length, first: byAssistant.length };
  },

  async tasks(asker, scope, now) {
    const { timeZone } = asker.workspace;
    const ends = momentOf(addDays(localTime(now, timeZone).day, 1), 0, timeZone).getTime();
    const [tasks, { callTasks }] = await Promise.all([
      listTasks(asker.context, scope.ids.length > 1 ? {} : { person: "me" }),
      workspaceTx(asker.workspaceId, (db) => readWaiting(db, asker, now, scope)),
    ]);
    const due = tasks.filter(
      (task) =>
        task.dueAt &&
        Date.parse(task.dueAt) < ends &&
        // Someone who waits for this call is in the list of people waiting.
        !callTasks.has(task.id) &&
        (task.assignedToId ? scope.ids.includes(task.assignedToId) : scope.nobody),
    );
    return due.length ? { tasks: due.slice(0, 8), more: Math.max(0, due.length - 8) } : null;
  },

  async bot(asker, scope, now) {
    const { list } = await lastWeek(asker, scope, now);
    const chats = figuresOf(list.filter((entry) => entry.kind === "conversation"));
    const unknown = await workspaceTx(asker.workspaceId, (db) =>
      db.botUnanswered.findMany({
        where: {
          lastAt: { gte: new Date(now.getTime() - 7 * DAY) },
          website: { is: { archivedAt: null } },
        },
        orderBy: [{ count: "desc" }, { lastAt: "desc" }],
        take: 3,
        select: { id: true, websiteId: true, sample: true, count: true, website: { select: { name: true } } },
      }),
    );
    if (!chats.written.length && !unknown.length) return null;
    return {
      all: chats.written.length,
      answered: chats.byAssistant.length,
      viewings: chats.byAssistant.filter((entry) => entry.visit !== null).length,
      website: unknown[0]?.websiteId ?? null,
      unknown: unknown.map(({ sample, website, ...entry }) => ({ ...entry, question: sample, website: website.name })),
    };
  },

  async offers(asker, scope, now) {
    const open = await listOffers(asker.context, { state: "open", ...(scope.all ? {} : { mine: "1" }) });
    const offers = open.filter(({ expiresAt }) => {
      const left = expiresAt ? Date.parse(expiresAt) - now.getTime() : 0;
      return left > 0 && left <= EXPIRING;
    });
    return offers.length ? { offers: offers.slice(0, SHOWN) } : null;
  },

  async match({ workspaceId, access }, scope, now) {
    return workspaceTx(workspaceId, async (db) => {
      const homes = await db.property.findMany({
        where: {
          AND: [
            readableWhere(access, "property"),
            assignedWithin(scope),
            { status: "ACTIVE", publishedAt: { gte: new Date(now.getTime() - FORTNIGHT * DAY) } },
          ],
        },
        orderBy: { publishedAt: "desc" },
        take: 20,
      });
      const matches = await db.match.findMany({
        where: { propertyId: { in: homes.map((home) => home.id) }, state: "NEW" },
        orderBy: { score: "desc" },
        select: { propertyId: true, requestId: true },
      });
      const requests = await db.request.findMany({
        where: { AND: [{ id: { in: matches.map((match) => match.requestId) } }, readableWhere(access, "request")] },
        select: { id: true, contactId: true },
      });
      const home = homes.find((entry) =>
        matches.some((match) => match.propertyId === entry.id && requests.some((request) => request.id === match.requestId)),
      );
      if (!home) return null;
      const wanted = new Set(matches.filter((match) => match.propertyId === home.id).map((match) => match.requestId));
      const contacts = await db.contact.findMany({
        where: {
          AND: [
            {
              id: { in: requests.filter((request) => wanted.has(request.id)).map((request) => request.contactId) },
              erasedAt: null,
            },
            readableWhere(access, "contact"),
          ],
        },
        select: { name: true, emails: true },
        take: 100,
      });
      if (!contacts.length) return null;
      let mailable = 0;
      for (const { emails } of contacts) if (emails[0] && (await mayContact(db, "EMAIL", emails[0]))) mailable++;
      const { id, name, area, city, price, currency, purpose } = home;
      return {
        home: {
          ...{ id, name, area: area ?? city, currency, purpose, price: price ? String(price) : null },
          photo: (await coversOf(db, [id])).get(id) ?? null,
        },
        people: contacts.map((contact) => contact.name),
        mailable,
      };
    });
  },

  async cash(asker, scope, now) {
    const { day } = localTime(now, asker.workspace.timeZone);
    const month = day.slice(0, 7);
    const { payments } = await readDealResults(asker, scope, { from: day, to: day }, now);
    const sums = new Map<string, Money>();
    for (const { currency, state, amount, month: when } of payments) {
      if (when !== month) continue;
      const sum = sums.get(currency) ?? { currency, paid: 0, owed: 0, hope: 0 };
      sums.set(currency, { ...sum, [state]: sum[state] + amount });
    }
    const own = asker.workspace.currency;
    const list = [...sums.values()].sort((a, b) => Number(b.currency === own) - Number(a.currency === own));
    return list.length ? { month, sums: list } : null;
  },

  async ahead(asker, scope, now) {
    const { timeZone } = asker.workspace;
    const { day } = localTime(now, timeZone);
    const events = await eventsOf(asker, scope, momentOf(addDays(day, 1), 0, timeZone), momentOf(addDays(day, 7), 0, timeZone));
    const viewings = events.filter((event) => event.type === "VIEWING");
    return {
      days: Array.from({ length: 6 }, (_, index) => {
        const next = addDays(day, index + 1);
        return {
          day: next,
          count: viewings.filter((event) => localTime(new Date(event.startsAt), timeZone).day === next).length,
        };
      }),
    };
  },

  async stale({ workspaceId, access }, scope, now) {
    return workspaceTx(workspaceId, async (db) => {
      const since = new Date(now.getTime() - FORTNIGHT * DAY);
      const visited = await db.event.findMany({
        where: { type: "VIEWING", status: { not: "CANCELLED" }, startsAt: { gte: since }, propertyId: { not: null } },
        select: { propertyId: true },
      });
      const homes = await db.property.findMany({
        where: {
          AND: [
            readableWhere(access, "property"),
            assignedWithin(scope),
            {
              status: { in: [...LIVE] },
              publishedAt: { lt: since },
              id: { notIn: [...new Set(visited.flatMap((event) => event.propertyId ?? []))] },
            },
          ],
        },
        orderBy: { publishedAt: "asc" },
        select: { id: true, name: true, area: true, city: true, publishedAt: true },
      });
      if (!homes.length) return null;
      const shown = homes.slice(0, SHOWN);
      const covers = await coversOf(
        db,
        shown.map((home) => home.id),
      );
      return {
        homes: shown.map(({ id, name, area, city, publishedAt }) => ({
          ...{ id, name, area: area ?? city, photo: covers.get(id) ?? null },
          days: Math.floor((now.getTime() - (publishedAt ?? now).getTime()) / DAY),
        })),
        more: homes.length - shown.length,
      };
    });
  },
};

/** What one widget shows, or null when there is nothing to do in it. */
export async function readWidget(context: CrmContext, name: string, now = new Date()): Promise<WidgetData[Widget]> {
  if (!isWidget(name)) throw notFound("This widget");
  const asker = await askerOf(context);
  if (!(await allowedFor(asker)).includes(name)) {
    // The first steps are gone as soon as someone wrote. The page that is still open asks once more.
    if (isFixed(name)) return null;
    throw notFound("This widget");
  }
  return READERS[name](asker, await scopeOf(asker), now);
}
