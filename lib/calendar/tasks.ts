import type { Task } from "@prisma/client";
import { z } from "zod";
import { may, mayCreate, mayField, reaches, readableWhere, type RecordFacts } from "@/lib/access/permissions";
import { signalContact } from "@/lib/automation/signals";
import { settleCallback } from "@/lib/calendar/callbacks";
import { CALL_RESULTS, PRIORITIES } from "@/lib/calendar/words";
import { workspaceTx, type Tx } from "@/lib/db";
import { diff, recordChange } from "@/lib/history/record";
import { forbidden, invalid, notFound } from "@/lib/http/errors";
import { definitionFor } from "@/lib/records/definitions";
import { factsOf as recordFacts, findReadable, type By, type Row } from "@/lib/records/engine";
import { notify } from "@/lib/records/notifications";
import { toInternational } from "@/lib/records/values";

const moment = z.iso.datetime({ offset: true, error: "Choose a day and time." }).transform((value) => new Date(value));
const link = { recordType: z.string().max(20).nullable(), recordId: z.string().max(40).nullable() };
const taskFields = z.object({
  name: z.string().trim().min(1, "Write what has to be done.").max(200),
  kind: z.enum(["task", "call"]),
  dueAt: moment.nullable(),
  priority: z.enum(PRIORITIES),
  notes: z.string().trim().max(5000).nullable(),
  assignedToId: z.string().max(40).nullable(),
  ...link,
});
export const taskInput = taskFields.partial().required({ name: true });
export const taskChange = taskFields.partial().extend({ done: z.boolean().optional() });

export type TaskView = {
  id: string;
  name: string;
  kind: string;
  dueAt: string | null;
  priority: Task["priority"];
  notes: string | null;
  assignedToId: string | null;
  doneAt: string | null;
  record: { type: string; slug: string; id: string; name: string } | null;
  can: { edit: boolean; delete: boolean };
};

const factsOf = (row: Omit<RecordFacts, "assignedIds"> & { assignedToId: string | null }): RecordFacts => ({
  ...row,
  assignedIds: [row.assignedToId],
});

/** The linked record's name, when the person may read it. */
async function linkOf(db: Tx, by: Pick<By, "access">, row: { recordType: string | null; recordId: string | null }) {
  const definition = row.recordType ? definitionFor(row.recordType) : undefined;
  if (!definition || !row.recordId) return null;
  const found = await findReadable(db, by.access, definition, row.recordId).catch(() => null);
  return found && { type: definition.type, slug: definition.slug, id: found.id, name: found.name };
}

async function checkLink(db: Tx, by: By, type?: string | null, id?: string | null) {
  if (!type || !id) return { recordType: null, recordId: null };
  const definition = definitionFor(type);
  if (!definition) throw invalid("Choose a record.");
  await findReadable(db, by.access, definition, id);
  return { recordType: type, recordId: id };
}

async function checkPerson(db: Tx, by: By, userId: string | null | undefined, before?: string | null) {
  if (userId === undefined || userId === before) return;
  if (![userId, before].filter((id): id is string => Boolean(id)).every((id) => reaches(by.access, "assign", id)))
    throw forbidden("You cannot give tasks to this person.");
  if (userId && !(await db.membership.count({ where: { userId, deactivatedAt: null } }))) throw notFound("This person");
}

export type TaskQuery = { state?: "open" | "done"; person?: string };

export async function listTasks(by: By, { state = "open", person }: TaskQuery): Promise<TaskView[]> {
  return workspaceTx(by.workspaceId, async (db) => {
    const tasks = await db.task.findMany({
      where: {
        AND: [
          readableWhere(by.access, "task"),
          { doneAt: state === "open" ? null : { not: null } },
          ...(person ? [{ assignedToId: person === "me" ? by.access.userId : person }] : []),
        ],
      },
      orderBy: state === "open" ? [{ dueAt: { sort: "asc", nulls: "last" } }, { createdAt: "asc" }] : [{ doneAt: "desc" }],
      take: 300,
    });
    return Promise.all(tasks.map((task) => viewOf(db, by, task)));
  });
}

async function viewOf(db: Tx, by: Pick<By, "access">, task: Task): Promise<TaskView> {
  return {
    id: task.id,
    name: task.name,
    kind: task.kind,
    dueAt: task.dueAt?.toISOString() ?? null,
    priority: task.priority,
    notes: task.notes,
    assignedToId: task.assignedToId,
    doneAt: task.doneAt?.toISOString() ?? null,
    record: await linkOf(db, by, task),
    can: { edit: may(by.access, "task", "edit", factsOf(task)), delete: may(by.access, "task", "delete", factsOf(task)) },
  };
}

/** One task, or "not found" when it does not exist or the person may not read it. */
export async function getTask(by: By, id: string): Promise<TaskView> {
  return workspaceTx(by.workspaceId, async (db) => {
    const task = await db.task.findFirst({ where: { AND: [{ id }, readableWhere(by.access, "task")] } });
    if (!task) throw notFound("This task");
    return viewOf(db, by, task);
  });
}

const subject = (task: Pick<Task, "id" | "name">) => ({ type: "task", id: task.id, label: task.name });

export async function createTask(by: By, input: z.infer<typeof taskInput>): Promise<string> {
  if (!mayCreate(by.access, "task")) throw forbidden();
  const { recordType, recordId, assignedToId = by.access.userId, notes, ...rest } = input;
  return workspaceTx(by.workspaceId, async (db) => {
    await checkPerson(db, by, assignedToId, by.access.userId);
    const task = await db.task.create({
      data: {
        ...rest,
        ...(await checkLink(db, by, recordType, recordId)),
        notes: notes || null,
        assignedToId,
        workspaceId: by.workspaceId,
        createdById: by.access.userId,
        teamIds: by.defaultTeamId ? [by.defaultTeamId] : [],
      },
    });
    await recordChange(db, by.workspaceId, by.actor, "created", subject(task));
    const notice = { recordType: "task", recordId: task.id, label: task.name };
    await notify(db, by.workspaceId, by.actor, [task.assignedToId], "assigned", notice);
    return task.id;
  });
}

export async function updateTask(by: By, id: string, input: z.infer<typeof taskChange>): Promise<void> {
  const { recordType, recordId, done, ...rest } = input;
  await workspaceTx(by.workspaceId, async (db) => {
    const before = await db.task.findFirst({ where: { AND: [{ id }, readableWhere(by.access, "task")] } });
    if (!before) throw notFound("This task");
    if (!may(by.access, "task", "edit", factsOf(before))) throw forbidden();
    await checkPerson(db, by, rest.assignedToId, before.assignedToId);
    const after = await db.task.update({
      where: { id },
      data: {
        ...rest,
        ...(recordType !== undefined && recordId !== before.recordId && (await checkLink(db, by, recordType, recordId))),
        ...(done !== undefined && { doneAt: done ? (before.doneAt ?? new Date()) : null }),
      },
    });
    if (done !== undefined) await settleCallback(db, id, after.doneAt);
    if (after.assignedToId !== before.assignedToId)
      await db.callbackRequest.updateMany({ where: { taskId: id }, data: { assignedToId: after.assignedToId } });
    const changes = diff(before, after, ["name", "dueAt", "priority", "notes", "kind"]);
    if (Boolean(before.doneAt) !== Boolean(after.doneAt))
      await recordChange(db, by.workspaceId, by.actor, after.doneAt ? "completed" : "reopened", subject(after), changes);
    else if (Object.keys(changes).length) await recordChange(db, by.workspaceId, by.actor, "updated", subject(after), changes);
    if (after.assignedToId !== before.assignedToId) {
      const notice = { recordType: "task", recordId: id, label: after.name };
      await notify(db, by.workspaceId, by.actor, [after.assignedToId], "assigned", notice);
    }
  });
}

export async function deleteTask(by: By, id: string): Promise<void> {
  await workspaceTx(by.workspaceId, async (db) => {
    const task = await db.task.findFirst({ where: { AND: [{ id }, readableWhere(by.access, "task")] } });
    if (!task) throw notFound("This task");
    if (!may(by.access, "task", "delete", factsOf(task))) throw forbidden();
    await db.task.delete({ where: { id } });
    // Taken off the list without a call: the person is no longer waiting for one.
    await db.callbackRequest.updateMany({
      where: { taskId: id, doneAt: null, cancelledAt: null },
      data: { cancelledAt: new Date(), taskId: null },
    });
    await db.notification.deleteMany({ where: { recordType: "task", recordId: id } });
    await recordChange(db, by.workspaceId, by.actor, "deleted", subject(task));
  });
}

// ------------------------------------------------------------------------------------------------ Calls made by hand

export const callInput = z.object({
  recordType: z.enum(["lead", "contact"]),
  recordId: z.string().max(40),
  phone: z.string().trim().max(40).optional(),
  direction: z.enum(["in", "out"]),
  startedAt: moment,
  minutes: z.number().min(0).max(1440).nullable().default(null),
  result: z.enum(CALL_RESULTS),
  note: z.string().trim().max(5000).default(""),
  /** Finishes the planned call this one belongs to. */
  taskId: z.string().max(40).optional(),
});

/** The person was reached, or has a message from us. Today counts the same calls as an answer. */
export const isAnswer = (call: { direction: string; result: string }): boolean =>
  call.result === "answered" || (call.direction === "out" && call.result === "voicemail");

/** A new lead that was reached is no longer new, so every list stops showing them as waiting. */
async function markContacted(db: Tx, by: By, lead: Row): Promise<void> {
  if (lead.status !== "NEW" || !may(by.access, "lead", "edit", recordFacts(lead))) return;
  if (!mayField(by.access, "lead", "status", "edit")) return;
  await db.lead.update({ where: { id: lead.id }, data: { status: "CONTACTED" } });
  const changes = { status: { from: "NEW", to: "CONTACTED" } };
  await recordChange(db, by.workspaceId, by.actor, "updated", { type: "lead", id: lead.id, label: lead.name }, changes);
}

export async function logCall(by: By, input: z.infer<typeof callInput>): Promise<string> {
  if (!mayCreate(by.access, "call")) throw forbidden();
  if (input.startedAt.getTime() > Date.now() + 60_000)
    throw invalid("Check the marked fields.", { startedAt: "This is in the future. Plan the call as a task instead." });
  const phone = input.phone ? toInternational(input.phone, by.workspace.country) : null;
  if (input.phone && !phone) throw invalid("Check the marked fields.", { phone: "Enter a phone number." });
  return workspaceTx(by.workspaceId, async (db) => {
    const definition = definitionFor(input.recordType)!;
    const row = await findReadable(db, by.access, definition, input.recordId);
    const call = await db.callLog.create({
      data: {
        workspaceId: by.workspaceId,
        recordType: input.recordType,
        recordId: input.recordId,
        phone,
        direction: input.direction,
        startedAt: input.startedAt,
        seconds: input.minutes === null ? null : Math.round(input.minutes * 60),
        result: input.result,
        note: input.note || null,
        assignedToId: by.access.userId,
        createdById: by.access.userId,
        teamIds: by.defaultTeamId ? [by.defaultTeamId] : [],
      },
    });
    await recordChange(db, by.workspaceId, by.actor, "created", { type: "call", id: call.id, label: row.name });
    const who = { type: input.recordType, id: input.recordId, label: row.name };
    await signalContact(db, by.workspaceId, "call", who, { by: by.actor.name, result: input.result });
    if (input.recordType === "lead" && isAnswer(input)) await markContacted(db, by, row);
    if (input.taskId) {
      const doneAt = new Date();
      const { count } = await db.task.updateMany({
        where: { AND: [{ id: input.taskId, doneAt: null }, readableWhere(by.access, "task", "edit")] },
        data: { doneAt },
      });
      if (count) await settleCallback(db, input.taskId, doneAt);
    }
    return call.id;
  });
}
