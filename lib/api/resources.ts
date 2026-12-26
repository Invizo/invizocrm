import { z } from "zod";
import type { ApiCaller } from "@/lib/api/keys";
import type { ApiType } from "@/lib/api/choices";
import {
  cancelEvent,
  createEvent,
  eventChange,
  eventInput,
  getEvent,
  listEvents,
  rangeQuery,
  updateEvent,
} from "@/lib/calendar/events";
import { createTask, deleteTask, getTask, listTasks, taskChange, taskInput, updateTask } from "@/lib/calendar/tasks";
import { workspaceTx } from "@/lib/db";
import { createDeal, dealInput, updateDeal } from "@/lib/deals/deals";
import {
  changeOffer,
  getOffer,
  listOffers,
  makeOffer,
  offerChange,
  offerInput,
  offerQuery,
  removeOffer,
} from "@/lib/deals/offers";
import { invalid, notFound } from "@/lib/http/errors";
import { DEFINITIONS, definitionFor, type RecordDefinition } from "@/lib/records/definitions";
import {
  create,
  createRecord,
  deleteRecord,
  getRecord,
  listRecords,
  PAGE_SIZE,
  rematch,
  updateRecord,
  type RecordView,
} from "@/lib/records/engine";
import { agentForLead } from "@/lib/records/leads";
import { listQueryOf, recordInput } from "@/lib/records/requests";
import { addNote, changeNote, deleteNote, getNote, listNotes, noteInput } from "@/lib/records/timeline";

/**
 * What the API offers, one entry per kind of record. Each entry calls the functions the screens call, so the rules
 * for a request are the rules for a click: rights, required fields, formats, duplicates and the history.
 */

type By = ApiCaller["by"];
export type Page = { data: unknown[]; page: number; pageSize: number; total: number };
export type Resource = {
  /** The address part, in the plural. */
  name: string;
  type: ApiType;
  list: (by: By, url: URL) => Promise<Page>;
  read: (by: By, id: string) => Promise<unknown>;
  /** Answers with the id of what was made. */
  create: (by: By, body: unknown) => Promise<string>;
  change: (by: By, id: string, body: unknown) => Promise<void>;
  remove: (by: By, id: string) => Promise<void>;
};

/** A record as the API gives it: its fields side by side, as they are also sent when adding or changing one. */
export function flat({ values, can: _can, ...rest }: RecordView): Record<string, unknown> {
  // The record's own fields win over what the screens add beside them under the same name.
  return { ...rest, ...values };
}

/** Lists that the screens show whole are cut into pages here. */
function pageOf<T>(rows: T[], url: URL): Page {
  const page = Math.max(1, Math.floor(Number(url.searchParams.get("page") ?? 1)) || 1);
  return { data: rows.slice((page - 1) * PAGE_SIZE, page * PAGE_SIZE), page, pageSize: PAGE_SIZE, total: rows.length };
}

const without = <T extends { can?: unknown }>({ can: _can, ...rest }: T) => rest;

function records(definition: RecordDefinition): Resource {
  return {
    name: definition.slug,
    type: definition.type as ApiType,
    async list(by, url) {
      const { rows, page, pageSize, total } = await listRecords(by, definition, listQueryOf(url.toString()));
      return { data: rows.map(flat), page, pageSize, total };
    },
    read: async (by, id) => flat(await getRecord(by, definition, id)),
    async create(by, body) {
      if (definition.type === "deal") return createDeal(by, { assignedToId: null, ...dealInput.parse(body) });
      const input = recordInput.parse(body);
      if (definition.type !== "lead" || input.assignedToId !== undefined)
        return createRecord(by, definition, { assignedToId: null, ...input });
      // A lead that names nobody goes to whom the workspace's rules choose, like one from the website.
      const { id } = await workspaceTx(by.workspaceId, async (db) => {
        const areas = Array.isArray(input.areas) ? input.areas.map(String) : [];
        return create(db, by, definition, { ...input, assignedToId: await agentForLead(db, { areas }) });
      });
      await rematch(by, definition, [id]);
      return id;
    },
    async change(by, id, body) {
      if (definition.type === "deal") await updateDeal(by, id, dealInput.parse(body));
      else await updateRecord(by, definition, id, recordInput.parse(body));
    },
    remove: (by, id) => deleteRecord(by, definition, id),
  };
}

const offerCreate = offerInput.extend({ dealId: z.string().max(40) });
const noteCreate = noteInput.extend({ recordType: z.string().max(20), recordId: z.string().max(40) });
const noteChange = noteInput.pick({ text: true });

/** The kind of record a note hangs on, from its name in the singular. */
function noteParent(type: string | null): RecordDefinition {
  const definition = type ? definitionFor(type) : undefined;
  if (!definition)
    throw invalid("Name the record the notes belong to.", {
      recordType: "Use lead, contact, company, property, request or deal.",
    });
  return definition;
}

export const RESOURCES: Resource[] = [
  ...Object.values(DEFINITIONS).map(records),
  {
    name: "offers",
    type: "offer",
    async list(by, url) {
      const query = offerQuery.safeParse({ state: url.searchParams.get("state") ?? "all" });
      if (!query.success) throw invalid("This list cannot be filtered that way.", { state: "Use open, decided or all." });
      return pageOf((await listOffers(by, query.data)).map(without), url);
    },
    read: async (by, id) => without(await getOffer(by, id)),
    async create(by, body) {
      const { dealId, ...input } = offerCreate.parse(body);
      return makeOffer(by, dealId, input);
    },
    change: (by, id, body) => changeOffer(by, id, offerChange.parse(body)),
    remove: removeOffer,
  },
  {
    name: "events",
    type: "event",
    async list(by, url) {
      const query = rangeQuery.safeParse({ from: url.searchParams.get("from"), to: url.searchParams.get("to") });
      if (!query.success)
        throw invalid("Name the time you ask for.", {
          from: "A day and time with its offset.",
          to: "A day and time with its offset.",
        });
      return pageOf((await listEvents(by, query.data)).map(without), url);
    },
    read: async (by, id) => without(await getEvent(by, id)),
    // An event that names no agent is on nobody's calendar.
    create: (by, body) => createEvent(by, { agentIds: [], ...eventInput.parse(body) }),
    change: (by, id, body) => updateEvent(by, id, eventChange.parse(body)),
    // An event is cancelled, and its guests are told, as on the calendar. It stays on record.
    remove: cancelEvent,
  },
  {
    name: "tasks",
    type: "task",
    async list(by, url) {
      const state = url.searchParams.get("state") === "done" ? "done" : "open";
      const person = url.searchParams.get("assignedToId") || undefined;
      return pageOf((await listTasks(by, { state, person })).map(without), url);
    },
    read: async (by, id) => without(await getTask(by, id)),
    create: (by, body) => createTask(by, { assignedToId: null, ...taskInput.parse(body) }),
    change: (by, id, body) => updateTask(by, id, taskChange.parse(body)),
    remove: deleteTask,
  },
  {
    name: "notes",
    type: "note",
    async list(by, url) {
      const id = url.searchParams.get("recordId");
      const definition = noteParent(url.searchParams.get("recordType"));
      if (!id) throw invalid("Name the record the notes belong to.", { recordId: "The id of the record." });
      const page = Math.max(1, Math.floor(Number(url.searchParams.get("page") ?? 1)) || 1);
      const { notes, total } = await listNotes(by, definition, id, page);
      return { data: notes, page, pageSize: 40, total };
    },
    read: getNote,
    async create(by, body) {
      const { recordType, recordId, ...input } = noteCreate.parse(body);
      return addNote(by, noteParent(recordType), recordId, input);
    },
    change: (by, id, body) => changeNote(by, id, noteChange.parse(body).text),
    remove: deleteNote,
  },
];

export function resourceOf(name: string): Resource {
  const found = RESOURCES.find((resource) => resource.name === name);
  if (!found) throw notFound("This address");
  return found;
}
