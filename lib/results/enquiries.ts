import { mayField, readableWhere } from "@/lib/access/permissions";
import { localTime, weekdayOf, type Day } from "@/lib/calendar/time";
import { workspaceTx, type Tx } from "@/lib/db";
import { invalid } from "@/lib/http/errors";
import { momentsOf, type Span } from "@/lib/results/periods";
import { assignedWithin, type Scope, type Viewer } from "@/lib/results/scope";
import { supportRules, workspaceSupportSettings } from "@/lib/support/effective-settings";
import { visitorName } from "@/lib/support/format";
import { HANDED_OFF_TAG } from "@/lib/support/permissions";
import { businessMinutesBetween, type BusinessHours, type DayKey } from "@/lib/support/targets";

/** Why an enquiry got no answer. */
export type NoAnswer = "assistant_down" | "passed_on" | "nobody" | "missed" | "voicemail";
/** Why the assistant passed one on. */
export type PassedOn = "asked" | "privacy" | "topic" | "upset" | "fact" | "down" | "other";

/**
 * One enquiry: a conversation, a request from a form, or a call that came in. Every figure of the results is made from a
 * list of these, so a number and the list behind it cannot differ.
 */
export type Enquiry = {
  id: string;
  kind: "conversation" | "lead" | "call";
  /** chat, website, phone, email, whatsapp, sms, portal, manual, or what the agency wrote as the source. */
  channel: string;
  name: string;
  /** The same for every contact of one person. */
  person: string;
  at: string;
  /** Weekday and hour of the agency's clock, Monday is 0. */
  weekday: number;
  hour: number;
  /** Written while the office was closed. */
  closed: boolean;
  about: string | null;
  /** Someone typed it in or it came without words, so there was no message to answer. */
  typed: boolean;
  by: "assistant" | "team" | null;
  /** Minutes until the first real answer. Null for a call that was picked up. */
  wait: number | null;
  noAnswer: NoAnswer | null;
  passed: PassedOn | null;
  agentId: string | null;
  /** Visits that were booked from it. */
  visit: "viewing" | "valuation" | null;
  deal: boolean;
  /** Open hours until it was solved, against the target of its website. Only for people who see all conversations. */
  solved: { minutes: number; late: boolean } | null;
  rating: { value: string; comment: string | null } | null;
  href: string;
};

/** More than this is not read at once: the person chooses a shorter period. */
export const MOST = 10_000;

const DAY_KEYS: DayKey[] = ["mon", "tue", "wed", "thu", "fri", "sat", "sun"];
const MINUTE = 60_000;

const SOURCES: Record<string, string> = {
  chat: "chat",
  chatbot: "chat",
  "website chat": "chat",
  website: "website",
  "listing page": "website",
  phone: "phone",
  call: "phone",
  email: "email",
  whatsapp: "whatsapp",
  sms: "sms",
  portal: "portal",
  manual: "manual",
};
const channelOf = (source: string) => SOURCES[source.trim().toLowerCase()] ?? source.trim();

/** Whether an office with these hours is open, and where the moment falls in its week. */
function placeInWeek(at: Date, hours: BusinessHours) {
  const { day, minutes } = localTime(at, hours.timezone);
  const window = hours.days[DAY_KEYS[weekdayOf(day) - 1]];
  return { closed: !window || minutes < window[0] || minutes >= window[1] };
}

const PASSED: Record<string, PassedOn> = {
  person_request: "asked",
  needs_person: "asked",
  privacy: "privacy",
  sensitive_topic: "topic",
  negative_sentiment: "upset",
  no_passages: "fact",
  low_confidence: "fact",
  unsupported: "fact",
  model_error: "down",
  rate_limited: "down",
  disabled: "down",
};

type Answers = { team: Date | null; assistant: Date | null };
const earliest = (...dates: (Date | null | undefined)[]) =>
  dates.reduce<Date | null>((first, date) => (date && (!first || date < first) ? date : first), null);

/** A person wrote back in the conversation, or the chatbot answered what was asked. Greetings and away messages are neither. */
async function chatAnswers(db: Tx, ids: string[]): Promise<Map<string, Answers>> {
  if (!ids.length) return new Map();
  const [team, assistant] = await Promise.all([
    db.supportMessage.groupBy({
      by: ["ticketId"],
      where: { ticketId: { in: ids }, authorType: "AGENT" },
      _min: { createdAt: true },
    }),
    db.botTurn.groupBy({ by: ["ticketId"], where: { ticketId: { in: ids }, outcome: "ANSWERED" }, _min: { createdAt: true } }),
  ]);
  const found = new Map<string, Answers>(ids.map((id) => [id, { team: null, assistant: null }]));
  for (const row of team) found.get(row.ticketId)!.team = row._min.createdAt;
  for (const row of assistant) if (row.ticketId) found.get(row.ticketId)!.assistant = row._min.createdAt;
  return found;
}

type Reached = { id: string; at: Date };

/**
 * When someone of the agency got in touch with these leads and contacts: a call that was answered, a message on a
 * machine, an email or text, or the note that they were answered.
 */
async function reachedOut(db: Tx, ids: string[]): Promise<Reached[]> {
  if (!ids.length) return [];
  const people = { recordType: { in: ["lead", "contact"] }, recordId: { in: ids } };
  const [calls, entries] = await Promise.all([
    db.callLog.findMany({
      where: { ...people, OR: [{ result: "answered" }, { direction: "out", result: "voicemail" }] },
      select: { recordId: true, startedAt: true },
    }),
    db.changeEntry.findMany({
      where: {
        ...people,
        actorKind: "PERSON",
        OR: [
          { action: { in: ["emailed", "messaged"] } },
          {
            action: "updated",
            changes: { path: ["status", "from"], equals: "NEW" },
            NOT: { changes: { path: ["status", "to"], equals: "SPAM" } },
          },
        ],
      },
      select: { recordId: true, createdAt: true },
    }),
  ]);
  return [
    ...calls.map((call) => ({ id: call.recordId!, at: call.startedAt })),
    ...entries.map((entry) => ({ id: entry.recordId, at: entry.createdAt })),
  ].sort((a, b) => a.at.getTime() - b.at.getTime());
}

const within = (scope: Scope, readable: object): object => ({ AND: [readable, assignedWithin(scope)] });

/** Every enquiry of these days that the person may see, newest first. */
export async function readEnquiries(viewer: Viewer, scope: Scope, span: Span): Promise<Enquiry[]> {
  const { workspaceId, access } = viewer;
  const { timeZone } = viewer.workspace;
  const { from, to } = momentsOf(span, timeZone);
  const at = { gte: from, lt: to };
  const { ids } = scope;
  const reads = (field: string) => mayField(access, "lead", field, "read");
  const leadsOfMine = within(scope, readableWhere(access, "lead"));
  // A conversation finds its branch itself, so its lead and contact are limited to people alone.
  const agents = { ...scope, branch: undefined };
  return workspaceTx(
    workspaceId,
    async (db) => {
      const [tickets, leads, calls] = await Promise.all([
        db.supportTicket.findMany({
          where: {
            createdAt: at,
            isSpam: false,
            // A window that was only opened is nobody's question.
            messages: { some: { authorType: "VISITOR" } },
            AND: [scope.branch?.tickets ?? {}],
            ...(scope.chats
              ? {}
              : {
                  OR: [
                    { assigneeId: { in: ids } },
                    { lead: { is: within(agents, readableWhere(access, "lead")) } },
                    { contact: { is: within(agents, readableWhere(access, "contact")) } },
                  ],
                }),
          },
          orderBy: { createdAt: "desc" },
          take: MOST + 1,
          select: {
            ...{ id: true, websiteId: true, channel: true, contactId: true, leadId: true, propertyId: true, status: true },
            ...{ assigneeId: true, tags: true, createdAt: true, solvedAt: true, priority: true, visitorKey: true },
            ...{ requesterName: true, requesterEmail: true, requesterPhone: true },
            lead: { select: { assignedToId: true, status: true } },
            contact: { select: { assignedToId: true } },
            rating: { select: { value: true, comment: true } },
          },
        }),
        db.lead.findMany({
          where: {
            AND: [
              leadsOfMine,
              // A list that was brought in from a file did not come in as enquiries.
              { createdAt: at, importId: null, erasedAt: null, status: { not: "SPAM" }, conversations: { none: {} } },
            ],
          },
          orderBy: { createdAt: "desc" },
          take: MOST + 1,
          select: {
            ...{ id: true, name: true, createdAt: true, createdById: true, assignedToId: true, source: true },
            ...{ propertyId: true, contactId: true, status: true, became: true },
          },
        }),
        db.callLog.findMany({
          where: {
            AND: [
              within(scope, readableWhere(access, "call")),
              { startedAt: at, direction: "in", result: { not: "wrong_number" } },
            ],
          },
          orderBy: { startedAt: "desc" },
          take: MOST + 1,
        }),
      ]);
      if (tickets.length + leads.length + calls.length > MOST)
        throw invalid("There are more than 10,000 enquiries in this period. Choose a shorter one.");

      const callLeads = calls.flatMap((call) => (call.recordType === "lead" && call.recordId ? [call.recordId] : []));
      const callContacts = calls.flatMap((call) => (call.recordType === "contact" && call.recordId ? [call.recordId] : []));
      const people = [
        ...tickets.flatMap((ticket) => [ticket.leadId, ticket.contactId]),
        ...leads.flatMap((lead) => [lead.id, lead.contactId]),
        ...calls.map((call) => call.recordId),
      ].filter((id): id is string => Boolean(id));
      const homes = [...tickets, ...leads].flatMap((row) => row.propertyId ?? []);
      const ticketIds = tickets.map((ticket) => ticket.id);
      const contactIds = [...new Set([...tickets, ...leads].flatMap((row) => row.contactId ?? []).concat(callContacts))];
      const [chats, touched, turns, places, namedLeads, namedContacts, visits, dealLinks, rulesOf, office] = await Promise.all([
        chatAnswers(db, ticketIds),
        reachedOut(db, [...new Set(people)]),
        db.botTurn.findMany({
          where: { ticketId: { in: ticketIds }, outcome: { not: "ANSWERED" } },
          orderBy: { createdAt: "asc" },
          select: { ticketId: true, outcome: true, reason: true },
        }),
        db.property.findMany({
          where: { AND: [{ id: { in: homes } }, readableWhere(access, "property")] },
          select: { id: true, name: true },
        }),
        db.lead.findMany({ where: { id: { in: callLeads } }, select: { id: true, name: true, contactId: true } }),
        db.contact.findMany({ where: { id: { in: callContacts } }, select: { id: true, name: true } }),
        db.event.findMany({
          where: {
            type: { in: ["VIEWING", "VALUATION"] },
            status: { not: "CANCELLED" },
            createdAt: { gte: from },
            OR: [{ ticketId: { in: ticketIds } }, { leadId: { in: people } }, { contactIds: { hasSome: contactIds } }],
          },
          orderBy: { createdAt: "asc" },
          select: { type: true, ticketId: true, leadId: true, contactIds: true, createdAt: true },
        }),
        db.dealContact.findMany({
          where: { contactId: { in: contactIds }, deal: { is: { createdAt: { gte: from } } } },
          select: { contactId: true, dealId: true, deal: { select: { createdAt: true } } },
        }),
        supportRules(
          workspaceId,
          tickets.map((ticket) => ticket.websiteId),
        ),
        workspaceSupportSettings(workspaceId),
      ]);

      const placeOf = new Map(places.map((place) => [place.id, place.name]));
      const leadName = new Map(namedLeads.map((lead) => [lead.id, lead]));
      const contactName = new Map(namedContacts.map((contact) => [contact.id, contact.name]));
      const touches = new Map<string, Date[]>();
      for (const { id, at: when } of touched) touches.set(id, [...(touches.get(id) ?? []), when]);
      /** The first time someone got in touch with this person after they wrote. */
      const answeredAfter = (since: Date, ...who: (string | null)[]) =>
        earliest(...who.map((id) => (id ? touches.get(id)?.find((when) => when >= since) : null)));
      const turnsOf = new Map<string, typeof turns>();
      for (const turn of turns) turnsOf.set(turn.ticketId!, [...(turnsOf.get(turn.ticketId!) ?? []), turn]);

      const common = (when: Date, hours: BusinessHours) => {
        const local = localTime(when, timeZone);
        return {
          at: when.toISOString(),
          weekday: weekdayOf(local.day as Day) - 1,
          hour: Math.floor(local.minutes / 60),
          closed: placeInWeek(when, hours).closed,
          visit: null,
          deal: false,
          solved: null,
          rating: null,
          passed: null,
        };
      };
      const answer = (since: Date, { team, assistant }: Answers) => {
        const first = earliest(team, assistant);
        return {
          by: first ? (first === assistant ? ("assistant" as const) : ("team" as const)) : null,
          wait: first ? Math.max(0, (first.getTime() - since.getTime()) / MINUTE) : null,
        };
      };

      const list: (Enquiry & { leadId: string | null; contactId: string | null })[] = [];
      for (const ticket of tickets) {
        const rules = rulesOf(ticket.websiteId);
        const chat = chats.get(ticket.id)!;
        const called = answeredAfter(ticket.createdAt, ticket.leadId, ticket.contactId);
        const { by, wait } = answer(ticket.createdAt, { team: earliest(chat.team, called), assistant: chat.assistant });
        const mine = turnsOf.get(ticket.id) ?? [];
        const routed = ticket.tags.includes(HANDED_OFF_TAG) || mine.some((turn) => turn.outcome === "ROUTED");
        const last = mine.at(-1)?.reason ?? null;
        const down = last !== null && PASSED[last] === "down";
        const minutes = ticket.solvedAt ? businessMinutesBetween(ticket.createdAt, ticket.solvedAt, rules.hours) : 0;
        list.push({
          ...common(ticket.createdAt, rules.hours),
          ...{ id: `conversation:${ticket.id}`, kind: "conversation", channel: ticket.channel.toLowerCase(), typed: false },
          name: visitorName(ticket),
          person: ticket.contactId ?? ticket.leadId ?? ticket.requesterEmail ?? ticket.visitorKey ?? ticket.id,
          about: placeOf.get(ticket.propertyId ?? "") ?? null,
          ...{ by, wait },
          noAnswer: by ? null : down ? "assistant_down" : routed ? "passed_on" : "nobody",
          passed: routed || (down && !by) ? (last ? (PASSED[last] ?? "other") : "asked") : null,
          agentId: ticket.assigneeId ?? ticket.lead?.assignedToId ?? ticket.contact?.assignedToId ?? null,
          solved:
            scope.chats && ticket.status === "SOLVED" && ticket.solvedAt
              ? { minutes, late: minutes > rules.resolution[ticket.priority] }
              : null,
          rating: scope.chats ? ticket.rating : null,
          href: `/support/inbox?ticket=${ticket.id}`,
          ...{ leadId: ticket.leadId, contactId: ticket.contactId },
        });
      }
      // Someone who called and was then noted down as a lead came in once, by phone.
      const called = new Map(calls.map((call) => [call.recordId, call.startedAt]));
      for (const lead of leads) {
        const call = called.get(lead.id);
        if (call && Math.abs(call.getTime() - lead.createdAt.getTime()) < 86_400_000) continue;
        const typed = lead.createdById !== null || lead.source === "manual";
        const { by, wait } = answer(lead.createdAt, {
          team: answeredAfter(lead.createdAt, lead.id, lead.contactId),
          assistant: null,
        });
        list.push({
          ...common(lead.createdAt, office.hours),
          ...{ id: `lead:${lead.id}`, kind: "lead", name: lead.name, person: lead.contactId ?? lead.id, typed },
          channel: reads("source") ? channelOf(lead.source) : "other",
          about: reads("propertyId") ? (placeOf.get(lead.propertyId ?? "") ?? null) : null,
          ...(typed ? { by: null, wait: null } : { by, wait }),
          noAnswer: typed || by ? null : "nobody",
          agentId: lead.assignedToId,
          deal: Array.isArray(lead.became) && lead.became.some((entry) => (entry as { slug?: string } | null)?.slug === "deals"),
          href: `/leads/${lead.id}`,
          ...{ leadId: lead.id, contactId: lead.contactId },
        });
      }
      for (const call of calls) {
        const lead = call.recordType === "lead" ? leadName.get(call.recordId ?? "") : undefined;
        const contactId = call.recordType === "contact" ? call.recordId : (lead?.contactId ?? null);
        const pickedUp = call.result === "answered";
        const back = pickedUp ? null : answeredAfter(call.startedAt, call.recordId, contactId);
        list.push({
          ...common(call.startedAt, office.hours),
          ...{ id: `call:${call.id}`, kind: "call", channel: "phone", typed: false, about: null },
          name: lead?.name ?? contactName.get(call.recordId ?? "") ?? call.phone ?? "",
          person: contactId ?? call.recordId ?? call.phone ?? call.id,
          by: pickedUp || back ? "team" : null,
          wait: back ? (back.getTime() - call.startedAt.getTime()) / MINUTE : null,
          noAnswer: pickedUp || back ? null : call.result === "voicemail" ? "voicemail" : "missed",
          agentId: call.assignedToId,
          href: call.recordType && call.recordId ? `/${call.recordType}s/${call.recordId}` : "/leads",
          ...{ leadId: call.recordType === "lead" ? call.recordId : null, contactId },
        });
      }
      list.sort((a, b) => b.at.localeCompare(a.at) || a.id.localeCompare(b.id));

      /** What came later belongs to the last time the person got in touch before it, so one visit counts once. */
      const lastBefore = (when: Date, fits: (entry: (typeof list)[number]) => boolean) =>
        list.find((entry) => fits(entry) && Date.parse(entry.at) <= when.getTime());
      for (const visit of visits) {
        const source =
          list.find((entry) => visit.ticketId !== null && entry.id === `conversation:${visit.ticketId}`) ??
          lastBefore(
            visit.createdAt,
            (entry) =>
              (visit.leadId !== null && entry.leadId === visit.leadId) ||
              (entry.contactId !== null && visit.contactIds.includes(entry.contactId)),
          );
        if (source) source.visit ??= visit.type === "VIEWING" ? "viewing" : "valuation";
      }
      const counted = new Set<string>();
      for (const link of dealLinks) {
        if (counted.has(link.dealId)) continue;
        const source = lastBefore(link.deal.createdAt, (entry) => entry.contactId === link.contactId);
        if (!source) continue;
        counted.add(link.dealId);
        source.deal = true;
      }
      return list.map(({ leadId: _lead, contactId: _contact, ...entry }) => entry);
    },
    { timeout: 30_000 },
  );
}
