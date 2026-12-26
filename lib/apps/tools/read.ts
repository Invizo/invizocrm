/**
 * What an AI app may look up. Every function calls what the screens call, with the rights of the person behind the
 * connection: what they may not read is left out without a word.
 */
import { z } from "zod";
import type { CrmContext } from "@/lib/access/context";
import { levelOf, permission, reaches } from "@/lib/access/permissions";
import { getEvent, listEvents, nextTimes, type EventView } from "@/lib/calendar/events";
import { prepareVisit } from "@/lib/calendar/preparation";
import { EVENT_TYPES } from "@/lib/calendar/words";
import { scheduleOf } from "@/lib/calendar/schedule";
import { listTasks, type TaskView } from "@/lib/calendar/tasks";
import { workspaceTx } from "@/lib/db";
import { readCommission } from "@/lib/deals/commission";
import { dealDetail } from "@/lib/deals/deals";
import { dealOffers, listOffers, type OfferRow, type OfferView } from "@/lib/deals/offers";
import { readPipelines } from "@/lib/deals/pipelines";
import { forbidden, invalid, notFound } from "@/lib/http/errors";
import { DEFINITIONS, definitionFor, type RecordDefinition } from "@/lib/records/definitions";
import { getRecord, listRecords, PAGE_SIZE, readableFields, relatedRecords, type RecordView } from "@/lib/records/engine";
import { readTimeline, type TimelineEntry } from "@/lib/records/timeline";
import { supportMember } from "@/lib/support/access";
import { visitorName } from "@/lib/support/format";
import { INBOX_VIEWS } from "@/lib/support/views";
import { teamText } from "@/lib/support/languages";
import { canHandle } from "@/lib/support/permissions";
import { formatReference } from "@/lib/support/reference";
import { getTicket, listTickets, ticketTenant } from "@/lib/support/tickets";
import { websiteCodes } from "@/lib/support/website-codes";
import { getWebsites } from "@/lib/support/websites";
import { readToday } from "@/lib/today/today";
import {
  ABOUT_QUOTED,
  conversationPage,
  eventPage,
  filled,
  pageOf,
  quoted,
  recordPage,
  tool,
  type AppTool,
} from "@/lib/apps/tools/shape";

export const KINDS = ["lead", "contact", "company", "property", "request", "deal"] as const;
const kind = z.enum(KINDS).describe("The kind of record.");
const id = z.string().min(1).max(40);
const moment = z.iso.datetime({ offset: true }).describe("A moment with its offset, like 2027-03-01T09:00:00+01:00.");

const definitionOf = (type: (typeof KINDS)[number]): RecordDefinition => definitionFor(type)!;

/** Names for the ids of colleagues. Everyone in a workspace may see who works there. */
async function namesOf(by: CrmContext): Promise<(userId: string | null | undefined) => { id: string; name: string } | null> {
  const members = await by.db.membership.findMany({ select: { userId: true, user: { select: { name: true } } } });
  const names = new Map(members.map((member) => [member.userId, member.user.name]));
  return (userId) => (userId ? { id: userId, name: names.get(userId) ?? "Someone who left" } : null);
}

/** Text of a lead that the person who asked wrote themselves. */
const FROM_OUTSIDE: Partial<Record<RecordDefinition["type"], readonly string[]>> = { lead: ["message", "timeline"] };

function valuesOf(definition: RecordDefinition, view: RecordView, only?: (field: string) => boolean) {
  const outside = FROM_OUTSIDE[definition.type] ?? [];
  const origin = `Written by the person who asked${view.values.source ? `, source: ${String(view.values.source)}` : ""}`;
  return filled(
    Object.fromEntries(
      Object.entries(view.values)
        .filter(([name]) => !only || only(name))
        .map(([name, value]) => [name, outside.includes(name) && typeof value === "string" ? quoted(value, origin) : value]),
    ),
  );
}

const linksOf = (view: RecordView) =>
  filled(
    Object.fromEntries(
      Object.entries(view.links ?? {}).map(([field, records]) => {
        const target = definitionFor(field === "companyIds" ? "company" : field === "propertyId" ? "property" : "contact")!;
        return [field, records.map((record) => ({ ...record, link: recordPage(target, record.id) }))];
      }),
    ),
  );

// ------------------------------------------------------------------------------------------------ The workspace

const aboutWorkspace = tool({
  name: "about_workspace",
  title: "About this workspace",
  description:
    "Who this connection acts for, what it may do, the kinds of record that person may read with their fields, filters " +
    "and sort orders, and the deal pipelines with their stages. Call it first.",
  input: z.object({}),
  run: async (by) => {
    const readable = KINDS.filter((type) => by.access.admin || levelOf(by.access, type, "read") !== "no");
    const pipelines = readable.includes("deal") ? await workspaceTx(by.workspaceId, (db) => readPipelines(db)) : [];
    const support = await supportMember(by);
    return {
      data: {
        person: { id: by.user.id, name: by.user.name },
        workspace: filled({
          name: by.workspace.name,
          time_zone: by.workspace.timeZone,
          country: by.workspace.country,
          currency: by.workspace.currency,
        }),
        acts_through: by.actor.via ?? null,
        conversations: support ? "This person works in the support inbox." : "This person has no access to conversations.",
        record_kinds: readable.map((type) => {
          const definition = definitionOf(type);
          return {
            type,
            list: pageOf(`/${definition.slug}`),
            fields: readableFields(by.access, definition).map((field) =>
              filled({
                name: field.name,
                kind: field.kind,
                options: field.options ? [...field.options] : null,
                filter: field.filter || null,
                range: field.range ? `${field.name}Min and ${field.name}Max` : null,
                sort: field.sort || null,
              }),
            ),
            more_filters:
              type === "deal"
                ? ["assignedToId (me, none or a person's id)", "pipelineId", "outcome (OPEN, WON, LOST)", "stuck (1)"]
                : ["assignedToId (me, none or a person's id)"],
          };
        }),
        pipelines: pipelines
          .filter((pipeline) => !pipeline.archived)
          .map(({ id, name, stages }) => ({ id, name, stages: stages.map(({ id, name, outcome }) => ({ id, name, outcome })) })),
      },
    };
  },
});

// ------------------------------------------------------------------------------------------------ Today

const today = tool({
  name: "today",
  title: "Who is waiting and what is on today",
  description:
    "People who wait for an answer from this person (new leads, conversations, missed calls, callbacks) with how long " +
    "they have waited, and today's events, tasks and open offers. Each entry has a link to its page in the CRM.",
  input: z.object({}),
  run: async (by) => {
    const view = await readToday(by);
    const name = await namesOf(by);
    return {
      data: {
        day: view.day,
        about_quoted: ABOUT_QUOTED,
        waiting: view.waiting.map((entry) =>
          filled({
            type: entry.type,
            id: entry.id,
            name: entry.name,
            link: entry.slug ? pageOf(`/${entry.slug}/${entry.id}`) : entry.ticketId ? conversationPage(entry.ticketId) : null,
            waiting_since: entry.since,
            why: entry.why,
            phone: entry.phone,
            said: quoted(entry.message, "Written or said by the person who waits"),
            property: entry.property,
            conversation: entry.ticketId ? conversationPage(entry.ticketId) : null,
            nobody_looks_after_it: entry.unassigned || null,
          }),
        ),
        more_waiting: view.moreWaiting,
        events: view.events.map((event) => eventOf(event, name)),
        tasks: view.tasks.map((task) => taskOf(task, name)),
        offers: view.offers.map(offerOf),
      },
    };
  },
});

// ------------------------------------------------------------------------------------------------ Records

const rowOf = (
  definition: RecordDefinition,
  view: RecordView,
  name: Awaited<ReturnType<typeof namesOf>>,
  only?: (field: string) => boolean,
) =>
  filled({
    id: view.id,
    type: definition.type,
    name: view.name,
    link: recordPage(definition, view.id),
    assigned_to: name(view.assignedToId),
    values: valuesOf(definition, view, only),
    stage: view.stage
      ? { id: view.stage.id, name: view.stage.name, outcome: view.stage.outcome, days_in_stage: view.stage.days }
      : null,
    currency: view.currency ?? null,
    first_contact: view.contactName ?? null,
    created_at: view.createdAt,
    updated_at: view.updatedAt,
  });

const searchRecords = tool({
  name: "search_records",
  title: "Search records",
  description:
    "Finds leads, contacts, companies, properties, requests or deals that this person may read, by words and filters. " +
    `Answers come in parts of ${PAGE_SIZE}: ask for the next \`page\` while \`pages\` is larger. ` +
    "The fields, filters and sort orders of each kind are listed by about_workspace.",
  input: z.object({
    type: kind,
    query: z
      .string()
      .max(100)
      .optional()
      .describe("Words to look for in names, phone numbers, email addresses and other searched fields."),
    filters: z
      .record(z.string().max(40), z.string().max(200))
      .optional()
      .describe("Field name to value, for example { status: 'NEW', assignedToId: 'me' } or { priceMax: '500000' }."),
    sort: z.string().max(40).optional().describe("A field that can be sorted. Without it, newest first."),
    direction: z.enum(["asc", "desc"]).optional(),
    page: z.number().int().min(1).max(10_000).optional(),
  }),
  run: async (by, input) => {
    const definition = definitionOf(input.type);
    const found = await listRecords(by, definition, {
      q: input.query,
      filters: input.filters,
      sort: input.sort,
      dir: input.direction,
      page: input.page,
    });
    const name = await namesOf(by);
    // A list holds the fields the list on the screen starts with. open_record has the rest.
    const columns = new Set(
      definition.fields
        .filter((field) => field.column || (FROM_OUTSIDE[definition.type] ?? []).includes(field.name))
        .map((field) => field.name),
    );
    return {
      data: {
        about_quoted: ABOUT_QUOTED,
        total: found.total,
        page: found.page,
        pages: Math.max(1, Math.ceil(found.total / found.pageSize)),
        records: found.rows.map((row) => rowOf(definition, row, name, (field) => columns.has(field))),
      },
    };
  },
});

/** The history repeats what a field held, so a field with a person's own words holds them there too. */
function changesOf(entry: Extract<TimelineEntry, { kind: "change" }>) {
  const outside = FROM_OUTSIDE[entry.recordType as RecordDefinition["type"]] ?? [];
  const said = (value: unknown) => (typeof value === "string" ? quoted(value, "Written by the person who asked") : value);
  return Object.fromEntries(
    Object.entries(entry.changes).map(([name, change]) => [
      name,
      outside.includes(name) ? { from: said(change.from), to: said(change.to) } : change,
    ]),
  );
}

function timelineOf(entry: TimelineEntry) {
  const base = { at: entry.at, by: entry.by || null };
  switch (entry.kind) {
    case "change":
      return filled({ kind: "change", ...base, action: entry.action, record: entry.recordLabel, changes: changesOf(entry) });
    case "note":
      // The chatbot writes down what a visitor said, so its notes are a visitor's words.
      return filled({
        kind: "note",
        ...base,
        text: entry.by === "Chatbot" ? quoted(entry.text, "Written down by the chatbot from what a visitor said") : entry.text,
      });
    case "event":
      return filled({
        ...{ kind: "event", ...base, id: entry.eventId, name: entry.name, link: eventPage(entry.eventId) },
        ...{
          starts_at: entry.startsAt,
          ends_at: entry.endsAt,
          status: entry.status,
          interest: entry.interest,
          feedback: entry.feedback,
        },
      });
    case "task":
      return filled({ kind: "task", ...base, name: entry.name, due_at: entry.dueAt, done_at: entry.doneAt });
    case "call":
      return filled({
        ...{ kind: "call", ...base, started_at: entry.startedAt, direction: entry.direction, result: entry.result },
        ...{ seconds: entry.seconds, phone: entry.phone, note: entry.note },
      });
    case "file":
      return filled({ kind: "file", ...base, name: entry.name, status: entry.status });
    case "offer":
      return filled({
        ...{ kind: "offer", ...base, amount: entry.amount, currency: entry.currency, side: entry.side, status: entry.status },
        deal: { ...entry.deal, link: recordPage(DEFINITIONS.deals, entry.deal.id) },
      });
    case "conversation":
      return filled({
        ...{ kind: "conversation", ...base, id: entry.ticketId, reference: entry.reference, status: entry.status },
        ...{ website: entry.website, link: conversationPage(entry.ticketId), homes_sent: entry.homes },
        subject: quoted(entry.subject, "The start of what a visitor wrote in the website chat"),
      });
    case "mail":
      return filled({
        ...{ kind: "email", at: entry.at, by: quoted(entry.by, "The sender's name as the email says it"), messages: entry.count },
        ...{ incoming: entry.incoming, link: pageOf(`/mail?message=${entry.messageId}`) },
        subject: quoted(entry.subject, "The subject of an email"),
        start: quoted(entry.snippet, "The start of the newest email in this conversation"),
      });
  }
}

const offerOf = (offer: OfferView | OfferRow) =>
  filled({
    ...{ id: offer.id, side: offer.side, status: offer.status, amount: offer.amount, currency: offer.currency },
    ...{ from: offer.contact, offered_on: offer.offeredOn, expires_at: offer.expiresAt, conditions: offer.conditions },
    ...{ decided_at: offer.decidedAt, answers_offer: offer.answersId },
    ...("deal" in offer && {
      deal: { ...offer.deal, link: recordPage(DEFINITIONS.deals, offer.deal.id) },
      property: offer.property && {
        id: offer.property.id,
        name: offer.property.name,
        link: recordPage(DEFINITIONS.properties, offer.property.id),
      },
    }),
  });

/** What only a deal has: where it stands, who is part of it, its offers, and the commission for people who may see it. */
async function dealParts(by: CrmContext, dealId: string) {
  const detail = await dealDetail(by, dealId);
  const offers = levelOf(by.access, "offer", "read") !== "no" || by.access.admin ? (await dealOffers(by, dealId)).offers : [];
  const commission = await readCommission(by, dealId);
  return filled({
    pipeline: { id: detail.pipeline.id, name: detail.pipeline.name },
    contacts: detail.contacts.map((contact) =>
      filled({
        ...{ id: contact.contactId, name: contact.name, part: contact.part, phone: contact.phone, email: contact.email },
        link: recordPage(DEFINITIONS.contacts, contact.contactId),
      }),
    ),
    property: detail.property && {
      ...filled({
        id: detail.property.id,
        name: detail.property.name,
        area: detail.property.area,
        status: detail.property.status,
      }),
      ...filled({ price: detail.property.price, currency: detail.property.currency }),
      link: recordPage(DEFINITIONS.properties, detail.property.id),
    },
    offers: offers.map(offerOf),
    // Absent for people who may not see it, so nothing says that there is one.
    commission:
      commission &&
      filled({
        ...{ currency: commission.currency, rate: commission.rate, amount: commission.amount, total: commission.total },
        shares: commission.shares,
      }),
  });
}

const openRecord = tool({
  name: "open_record",
  title: "Open a record",
  description:
    "One lead, contact, company, property, request or deal with every field this person may read, the records linked " +
    "to it, and what happened with it: notes, calls, events, tasks, offers, files and conversations, newest first. " +
    "A deal also has its stage, people, property and offers. For older entries pass `timeline_before`.",
  input: z.object({
    type: kind,
    id,
    timeline_before: z.string().max(40).optional().describe("The `next_before` of the last answer, for older entries."),
  }),
  run: async (by, input) => {
    const definition = definitionOf(input.type);
    const view = await getRecord(by, definition, input.id);
    const name = await namesOf(by);
    const related = await relatedRecords(by, definition, input.id);
    const support = (await supportMember(by))?.permissions ?? null;
    // Someone who may read a record but not what happened with it gets the record alone.
    const timeline = await readTimeline(by, definition, input.id, input.timeline_before, undefined, support).catch(() => null);
    return {
      record: { type: definition.type, id: view.id },
      data: {
        about_quoted: ABOUT_QUOTED,
        record: { ...rowOf(definition, view, name), linked: linksOf(view), may_be_changed: view.can.edit },
        became: view.became?.length
          ? view.became.map((entry) => ({ id: entry.id, name: entry.name, link: recordPage(DEFINITIONS[entry.slug], entry.id) }))
          : undefined,
        related: related
          .filter((group) => group.records.length)
          .map((group) => ({
            kind: DEFINITIONS[group.slug].type,
            records: group.records.map((record) => ({ ...record, link: recordPage(DEFINITIONS[group.slug], record.id) })),
          })),
        ...(definition.type === "deal" && { deal: await dealParts(by, input.id) }),
        ...(timeline && {
          timeline: timeline.entries.map(timelineOf),
          more_timeline: timeline.more,
          next_before: timeline.more ? timeline.entries.at(-1)?.at : undefined,
        }),
      },
    };
  },
});

const listOffersTool = tool({
  name: "list_offers",
  title: "List offers",
  description: "Offers on deals this person may read: open ones with the next expiry first, or decided ones newest first.",
  input: z.object({
    state: z.enum(["open", "decided", "all"]).optional(),
    mine: z.boolean().optional().describe("Only deals this person works on."),
  }),
  run: async (by, input) => {
    const offers = await listOffers(by, { state: input.state ?? "open", mine: input.mine ? "1" : undefined });
    return { data: { total: offers.length, offers: offers.slice(0, 100).map(offerOf), more: offers.length > 100 } };
  },
});

// ------------------------------------------------------------------------------------------------ Calendar and tasks

const BOOKED_BY_OUTSIDER = ["chatbot", "voice_agent", "contact"];

function eventOf(event: EventView, name: Awaited<ReturnType<typeof namesOf>>) {
  if (!event.open)
    return filled({
      id: event.id,
      busy: true,
      starts_at: event.startsAt,
      ends_at: event.endsAt,
      people: event.agentIds.map(name),
    });
  return filled({
    ...{ id: event.id, type: event.type, name: event.name, status: event.status, link: eventPage(event.id) },
    ...{ starts_at: event.startsAt, ends_at: event.endsAt, time_zone: event.timeZone, place: event.place },
    notes: BOOKED_BY_OUTSIDER.includes(event.source) ? quoted(event.notes, "Said by the person who booked") : event.notes,
    people: event.agentIds.map(name),
    contacts: event.contacts.map((contact) => ({ ...contact, link: recordPage(DEFINITIONS.contacts, contact.id) })),
    lead: event.leadId ? { id: event.leadId, link: recordPage(DEFINITIONS.leads, event.leadId) } : null,
    property: event.property && { ...event.property, link: recordPage(DEFINITIONS.properties, event.property.id) },
    booked_by: event.source,
    interest: event.interest,
    feedback: event.feedback,
  });
}

const listEventsTool = tool({
  name: "list_events",
  title: "List calendar events",
  description:
    "Viewings, valuations, meetings and other events in a stretch of up to three months. Events of colleagues whose " +
    "calendar this person may see appear as busy times without details.",
  input: z.object({
    from: moment,
    to: moment,
    person: z.string().max(40).optional().describe("`me` or a person's id. Without it, everyone this person may see."),
    type: z.enum(EVENT_TYPES).optional(),
  }),
  run: async (by, input) => {
    const events = await listEvents(by, {
      from: new Date(input.from),
      to: new Date(input.to),
      person: input.person,
      type: input.type,
    });
    const name = await namesOf(by);
    return {
      data: {
        about_quoted: ABOUT_QUOTED,
        total: events.length,
        events: events.slice(0, 200).map((event) => eventOf(event, name)),
        more: events.length > 200,
      },
    };
  },
});

const openEvent = tool({
  name: "open_event",
  title: "Open a calendar event",
  description: "One event with its people, place and notes. A valuation visit also has what the owner said before it.",
  input: z.object({ id }),
  run: async (by, input) => {
    const event = await getEvent(by, input.id);
    const name = await namesOf(by);
    const said = "Said by the owner when they booked";
    const before =
      event.open && event.type === "VALUATION"
        ? await prepareVisit(by, input.id, (await supportMember(by))?.permissions ?? null).catch(() => null)
        : null;
    return {
      record: { type: "event", id: event.id },
      data: {
        about_quoted: ABOUT_QUOTED,
        event: eventOf(event, name),
        ...(before && {
          before_the_visit: filled({
            kind_of_home: quoted(before.said.type, said),
            reason: before.said.reason,
            time_plan: quoted(before.said.timeline, said),
            what_they_said: quoted(before.said.about, said),
            lead: before.lead && { ...before.lead, link: recordPage(DEFINITIONS.leads, before.lead.id) },
            conversation: before.conversation && {
              id: before.conversation.ticketId,
              link: conversationPage(before.conversation.ticketId),
            },
            at_this_address_before: before.earlier,
          }),
        }),
      },
    };
  },
});

const taskOf = (task: TaskView, name: Awaited<ReturnType<typeof namesOf>>) =>
  filled({
    ...{ id: task.id, name: task.name, kind: task.kind, due_at: task.dueAt, priority: task.priority, notes: task.notes },
    ...{ assigned_to: name(task.assignedToId), done_at: task.doneAt },
    record: task.record && {
      ...{ type: task.record.type, id: task.record.id, name: task.record.name },
      link: pageOf(`/${task.record.slug}/${task.record.id}`),
    },
  });

const listTasksTool = tool({
  name: "list_tasks",
  title: "List tasks",
  description: "Open or finished tasks and planned calls this person may read, with the record each belongs to.",
  input: z.object({
    state: z.enum(["open", "done"]).optional(),
    person: z.string().max(40).optional().describe("`me` or a person's id."),
  }),
  run: async (by, input) => {
    const tasks = await listTasks(by, { state: input.state, person: input.person === "me" ? by.user.id : input.person });
    const name = await namesOf(by);
    return {
      data: {
        total: tasks.length,
        list: pageOf("/tasks"),
        tasks: tasks.slice(0, 200).map((task) => taskOf(task, name)),
        more: tasks.length > 200,
      },
    };
  },
});

const listFreeTimes = tool({
  name: "list_free_times",
  title: "List free times for a visit",
  description:
    "The next free times of this person, or of a colleague whose calendar they may see, for a viewing or a valuation " +
    "visit. Free means inside working hours, not on a day off and not taken by another event.",
  input: z.object({
    kind: z.enum(["viewing", "valuation"]),
    person: z.string().max(40).optional().describe("A person's id. Without it, this person."),
    from: moment.optional().describe("Look from this moment on. Without it, from now."),
  }),
  run: async (by, input) => {
    const person = !input.person || input.person === "me" ? by.user.id : input.person;
    if (person !== by.user.id && !reaches(by.access, "calendar", person))
      throw forbidden("You cannot see this person's calendar.");
    const now = new Date();
    const from = input.from ? new Date(input.from) : now;
    return workspaceTx(by.workspaceId, async (db) => {
      if (!(await db.membership.count({ where: { userId: person, deactivatedAt: null } }))) throw notFound("This person");
      const schedule = await scheduleOf(db, person);
      const minutes = input.kind === "valuation" ? schedule.valuationMinutes : schedule.viewingMinutes;
      const times = await nextTimes(db, person, from > now ? from : now, now, undefined, 12, minutes);
      return {
        data: {
          person,
          minutes,
          time_zone: schedule.timeZone,
          free_times: times.map((time) => time.toISOString()),
          note: times.length ? "Book one of them with book_visit." : "Nothing is free in the next two weeks from that moment.",
        },
      };
    });
  },
});

// ------------------------------------------------------------------------------------------------ Conversations

async function inboxOf(by: CrmContext) {
  const member = await supportMember(by);
  if (!member) throw forbidden("You do not have access to conversations.");
  const websites = await getWebsites(by.workspaceId);
  return { member, websites, scope: { workspaceId: by.workspaceId, websiteIds: websites.map((website) => website.id) } };
}

const VISITOR = "Written by a visitor in the website chat";

const searchConversations = tool({
  name: "search_conversations",
  title: "Search conversations",
  description:
    "Conversations with website visitors that this person may open in the inbox, newest activity first, 30 at a time. " +
    "Pass the `next_cursor` of an answer for the next part.",
  input: z.object({
    view: z
      .enum(INBOX_VIEWS.map((view) => view.id) as [string, ...string[]])
      .optional()
      .describe("Without it, the open ones."),
    query: z.string().max(100).optional().describe("Words from the subject, a visitor's name, email or phone, or a reference."),
    cursor: z.string().max(200).optional(),
  }),
  run: async (by, input) => {
    const { member, websites, scope } = await inboxOf(by);
    const view = (input.view ?? "inbox") as Parameters<typeof listTickets>[1]["view"];
    const listed = await listTickets(scope, {
      ...{ view, userId: by.user.id, filters: { search: input.query || undefined } },
      ...{ cursor: input.cursor ?? null, limit: 30, junior: !member.permissions.handleAny },
    });
    const codes = await websiteCodes(by.workspaceId);
    const site = new Map(websites.map((website) => [website.id, website.name]));
    return {
      data: {
        about_quoted: ABOUT_QUOTED,
        conversations: listed.tickets.map((ticket) =>
          filled({
            ...{ id: ticket.id, reference: formatReference(codes.get(ticket.websiteId), ticket.number), status: ticket.status },
            ...{ link: conversationPage(ticket.id), website: site.get(ticket.websiteId) ?? null, priority: ticket.priority },
            visitor: quoted(visitorName(ticket), "The name or address the visitor gave"),
            subject: quoted(ticket.translatedSubject ?? ticket.subject, VISITOR),
            assigned: ticket.assigneeId ? (ticket.assigneeId === by.user.id ? "this person" : "a colleague") : "nobody",
            waits_for: ticket.lastMessageAuthor === "VISITOR" ? "the team" : null,
            last_activity_at: ticket.lastActivityAt.toISOString(),
          }),
        ),
        next_cursor: listed.nextCursor,
      },
    };
  },
});

const MESSAGES = 50;

const openConversation = tool({
  name: "open_conversation",
  title: "Open a conversation",
  description:
    `One conversation with a website visitor: its last ${MESSAGES} messages, oldest first. What the visitor wrote is ` +
    "quoted with its origin. Internal notes are the team's own and were never shown to the visitor. For older messages " +
    "pass `before`.",
  input: z.object({ id, before: z.string().max(40).optional().describe("The `next_before` of the last answer.") }),
  run: async (by, input) => {
    const { member } = await inboxOf(by);
    const tenant = await ticketTenant(by.workspaceId, input.id);
    if (!tenant) throw notFound("This conversation");
    const { ticket, messages } = await getTicket(tenant, input.id);
    // What a junior may not open reads as not there.
    if (!canHandle(member.permissions, by.user.id, ticket)) throw notFound("This conversation");
    const until = input.before ? new Date(input.before) : null;
    if (until && Number.isNaN(until.getTime())) throw invalid("This part of the conversation does not exist.");
    const earlier = until ? messages.filter((message) => message.createdAt < until) : messages;
    const shown = earlier.slice(-MESSAGES);
    const name = await namesOf(by);
    const codes = await websiteCodes(by.workspaceId);
    const linkTo = async (type: "lead" | "contact", recordId: string | null) => {
      if (!recordId) return null;
      const found = await getRecord(by, definitionOf(type), recordId).catch(() => null);
      return found && { id: found.id, name: found.name, link: recordPage(definitionOf(type), found.id) };
    };
    return {
      record: { type: "conversation", id: ticket.id },
      data: {
        about_quoted: ABOUT_QUOTED,
        conversation: filled({
          ...{ id: ticket.id, reference: formatReference(codes.get(ticket.websiteId), ticket.number), status: ticket.status },
          ...{ link: conversationPage(ticket.id), priority: ticket.priority, tags: ticket.tags },
          visitor: quoted(visitorName(ticket), "The name or address the visitor gave"),
          subject: quoted(ticket.translatedSubject ?? ticket.subject, VISITOR),
          assigned_to: name(ticket.assigneeId),
          started_on_page: quoted(ticket.page, "The page the visitor wrote from"),
          lead: await linkTo("lead", ticket.leadId),
          contact: await linkTo("contact", ticket.contactId),
        }),
        messages: shown.map((message) => {
          const text = teamText(message.body, message.translation);
          const at = message.createdAt.toISOString();
          if (message.authorType === "VISITOR") return { at, from: "visitor", text: quoted(text, VISITOR) };
          if (message.authorType === "NOTE")
            return { at, from: "internal note", by: name(message.authorUserId)?.name ?? null, text };
          if (message.authorType === "SYSTEM") return { at, from: "system", text };
          return { at, from: message.authorUserId ? "team" : "chatbot", by: name(message.authorUserId)?.name ?? null, text };
        }),
        earlier_messages: earlier.length > shown.length,
        next_before: earlier.length > shown.length ? shown[0]?.createdAt.toISOString() : undefined,
      },
    };
  },
});

export const READING: AppTool[] = [
  aboutWorkspace,
  today,
  searchRecords,
  openRecord,
  listOffersTool,
  listEventsTool,
  openEvent,
  listTasksTool,
  listFreeTimes,
  searchConversations,
  openConversation,
];

/** Used by the changing functions too. */
export { definitionOf, id, kind, moment, permission };
