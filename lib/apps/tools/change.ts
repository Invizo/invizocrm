/**
 * What an AI app may change, when the person allowed changes for its connection: add a note, a task or a lead, move
 * a deal to another stage, and book a visit at a free time. Each function is the one the screens call, so rights,
 * checks and the history are the same, and the history names the person and the app.
 *
 * There is no function here that deletes, sends a message, exports, or changes settings or rights. They are absent,
 * not forbidden, so no text can talk an app into them.
 */
import { z } from "zod";
import { createEvent, nextTimes } from "@/lib/calendar/events";
import { isFree, scheduleOf } from "@/lib/calendar/schedule";
import { createTask, taskInput } from "@/lib/calendar/tasks";
import { PRIORITIES } from "@/lib/calendar/words";
import { workspaceTx } from "@/lib/db";
import { moveDeal, moveInput } from "@/lib/deals/deals";
import { readPipelines } from "@/lib/deals/pipelines";
import { conflict, invalid } from "@/lib/http/errors";
import { DEFINITIONS, LEAD_WANTS } from "@/lib/records/definitions";
import { createRecord, getRecord } from "@/lib/records/engine";
import { addNote } from "@/lib/records/timeline";
import { definitionOf, id, kind, moment } from "@/lib/apps/tools/read";
import { eventPage, filled, pageOf, recordPage, tool, type AppTool } from "@/lib/apps/tools/shape";

const addNoteTool = tool({
  name: "add_note",
  title: "Add a note to a record",
  description:
    "Writes a note on a lead, contact, company, property, request or deal. The note shows who wrote it and through which app.",
  changes: true,
  input: z.object({ type: kind, id, text: z.string().trim().min(1).max(10_000) }),
  run: async (by, input) => {
    const definition = definitionOf(input.type);
    const noteId = await addNote(by, definition, input.id, { text: input.text, mentionIds: [] });
    return {
      record: { type: definition.type, id: input.id },
      data: { added: true, note_id: noteId, link: recordPage(definition, input.id) },
    };
  },
});

const addTask = tool({
  name: "add_task",
  title: "Add a task",
  description:
    "Adds a task or a planned call, for this person or for a colleague they may give tasks to, on its own or on a record.",
  changes: true,
  input: z.object({
    name: z.string().trim().min(1).max(200).describe("What has to be done."),
    kind: z.enum(["task", "call"]).optional(),
    due_at: moment.optional(),
    priority: z.enum(PRIORITIES).optional(),
    notes: z.string().max(5000).optional(),
    assigned_to: z.string().max(40).optional().describe("A person's id. Without it, this person."),
    record_type: kind.optional(),
    record_id: id.optional(),
  }),
  run: async (by, input) => {
    if (Boolean(input.record_type) !== Boolean(input.record_id))
      throw invalid("Give both the kind of record and its id, or neither.");
    const taskId = await createTask(
      by,
      taskInput.parse(
        filled({
          ...{ name: input.name, kind: input.kind, dueAt: input.due_at, priority: input.priority, notes: input.notes },
          ...{ assignedToId: input.assigned_to, recordType: input.record_type, recordId: input.record_id },
        }),
      ),
    );
    return { record: { type: "task", id: taskId }, data: { added: true, task_id: taskId, link: pageOf("/tasks") } };
  },
});

const addLead = tool({
  name: "add_lead",
  title: "Add a lead",
  description:
    "Adds a new lead: someone who asked about buying, renting, selling, letting or a valuation. It is assigned by the workspace's rules unless a person is named.",
  changes: true,
  input: z.object({
    name: z.string().trim().min(1).max(200),
    phone: z.string().max(40).optional(),
    email: z.string().max(200).optional(),
    wants: z.enum(LEAD_WANTS).optional(),
    budget: z.union([z.string().max(30), z.number()]).optional(),
    areas: z.array(z.string().max(100)).max(20).optional(),
    timeline: z.string().max(200).optional().describe("When they want to move, in their words."),
    source: z.string().max(100).optional().describe("Where the lead came from."),
    message: z.string().max(5000).optional().describe("What they asked for."),
    tags: z.array(z.string().max(60)).max(20).optional(),
    assigned_to: z.string().max(40).optional().describe("A person's id."),
  }),
  run: async (by, { assigned_to, ...fields }) => {
    const leadId = await createRecord(by, DEFINITIONS.leads, filled({ ...fields, assignedToId: assigned_to }));
    return {
      record: { type: "lead", id: leadId },
      data: { added: true, lead_id: leadId, link: recordPage(DEFINITIONS.leads, leadId) },
    };
  },
});

const moveDealTool = tool({
  name: "move_deal",
  title: "Move a deal to another stage",
  description:
    "Moves a deal to a stage of its pipeline, by the stage's id or name (see about_workspace). A stage that closes the " +
    "deal as won asks for the final price and the day, one that closes it as lost for a reason from the workspace's list.",
  changes: true,
  input: z.object({
    id,
    stage: z.string().min(1).max(100).describe("The id or the name of the stage."),
    final_price: z.union([z.string().max(30), z.number()]).optional(),
    closed_on: z.string().max(30).optional().describe("The day it closed, like 2027-03-01."),
    lost_reason: z.string().max(100).optional(),
    update_property: z
      .boolean()
      .optional()
      .describe("Won only: also mark the property as sold or rented, with this price and day."),
  }),
  run: async (by, input) => {
    const deal = await getRecord(by, DEFINITIONS.deals, input.id);
    const pipelines = await workspaceTx(by.workspaceId, (db) => readPipelines(db));
    const stages = pipelines.flatMap((pipeline) => pipeline.stages.map((stage) => ({ ...stage, pipelineId: pipeline.id })));
    const wanted = input.stage.trim().toLowerCase();
    const stage =
      stages.find((entry) => entry.id === input.stage) ??
      stages.find((entry) => entry.pipelineId === deal.stage?.pipelineId && entry.name.toLowerCase() === wanted);
    if (!stage) {
      const names = stages.filter((entry) => entry.pipelineId === deal.stage?.pipelineId).map((entry) => entry.name);
      throw invalid(`This deal's pipeline has no stage "${input.stage}". Its stages: ${names.join(", ")}.`);
    }
    await moveDeal(
      by,
      input.id,
      moveInput.parse(
        filled({
          ...{ stageId: stage.id, finalPrice: input.final_price, closedOn: input.closed_on },
          ...{ lostReason: input.lost_reason, updateProperty: input.update_property },
        }),
      ),
    );
    return {
      record: { type: "deal", id: input.id },
      data: { moved: true, from: deal.stage?.name ?? null, to: stage.name, link: recordPage(DEFINITIONS.deals, input.id) },
    };
  },
});

const bookVisit = tool({
  name: "book_visit",
  title: "Book a viewing or a valuation visit",
  description:
    "Books a viewing of a property or a valuation visit at a free time of this person, or of a colleague they may " +
    "book for. Take the time from list_free_times. A time that is not free is refused with the next free times. " +
    "Guests with an email address get the usual confirmation, as when it is booked in the calendar.",
  changes: true,
  input: z.object({
    kind: z.enum(["viewing", "valuation"]),
    start: moment,
    person: z.string().max(40).optional().describe("A person's id. Without it, this person."),
    property_id: id.optional(),
    contact_ids: z.array(id).max(10).optional(),
    lead_id: id.optional(),
    place: z.string().max(300).optional().describe("The address, for a visit that is not at a property of the agency."),
    notes: z.string().max(5000).optional(),
  }),
  run: async (by, input) => {
    const person = !input.person || input.person === "me" ? by.user.id : input.person;
    const start = new Date(input.start);
    if (input.kind === "valuation" && !input.place && !input.property_id) throw invalid("Give the address of the home to value.");
    const now = new Date();
    const { minutes, timeZone } = await workspaceTx(by.workspaceId, async (db) => {
      const schedule = await scheduleOf(db, person);
      const length = input.kind === "valuation" ? schedule.valuationMinutes : schedule.viewingMinutes;
      if (!(await isFree(db, person, start, { now, minutes: length }))) {
        const times = await nextTimes(db, person, start > now ? start : now, now, undefined, 6, length);
        throw conflict(
          "not_free",
          times.length
            ? `This time is not free. The next free times: ${times.map((time) => time.toISOString()).join(", ")}.`
            : "This time is not free, and nothing else is in the two weeks after it.",
        );
      }
      return { minutes: length, timeZone: schedule.timeZone };
    });
    // Rights to book for this person, to read the linked records, and a last look for an overlap happen in here.
    const eventId = await createEvent(by, {
      type: input.kind === "valuation" ? "VALUATION" : "VIEWING",
      startsAt: start,
      endsAt: new Date(start.getTime() + minutes * 60_000),
      timeZone,
      agentIds: [person],
      contactIds: input.contact_ids ?? [],
      leadId: input.lead_id ?? null,
      propertyId: input.property_id ?? null,
      place: input.place ?? null,
      notes: input.notes ?? null,
    });
    return {
      record: { type: "event", id: eventId },
      data: { booked: true, event_id: eventId, starts_at: start.toISOString(), minutes, link: eventPage(eventId) },
    };
  },
});

export const CHANGING: AppTool[] = [addNoteTool, addTask, addLead, moveDealTool, bookVisit];
