import type { Task } from "@prisma/client";
import { z } from "zod";
import { may, reaches } from "@/lib/access/permissions";
import { addDays, localTime, momentOf } from "@/lib/calendar/time";
import { workspaceDb, workspaceTx, type Tx } from "@/lib/db";
import { findEditable } from "@/lib/deals/deals";
import { checklistOf } from "@/lib/deals/pipelines";
import { diff, recordChange } from "@/lib/history/record";
import { conflict, forbidden, notFound } from "@/lib/http/errors";
import { DEFINITIONS } from "@/lib/records/definitions";
import { factsOf, findReadable, type By, type Row } from "@/lib/records/engine";
import { notify } from "@/lib/records/notifications";

/** Steps are due at the end of the working day. */
const DUE = 17 * 60;

export type StepView = {
  id: string;
  name: string;
  dueAt: string | null;
  doneAt: string | null;
  assignedToId: string | null;
};
export type Checklist = { steps: StepView[]; mayEdit: boolean };

const stepsWhere = (dealId: string) => ({ recordType: "deal", recordId: dealId, step: { not: null } });

/** The deal's steps from its pipeline's template, as tasks of the people who do them. Only once per deal. */
export async function addChecklist(db: Tx, by: By, deal: Row, now = new Date()): Promise<number> {
  if (await db.task.count({ where: stepsWhere(deal.id) })) return 0;
  const { pipeline } = await db.stage.findUniqueOrThrow({
    where: { id: String(deal.stageId) },
    include: { pipeline: true },
  });
  const template = checklistOf(pipeline);
  if (!template.length) return 0;
  const { timeZone } = await db.workspace.findFirstOrThrow({ select: { timeZone: true } });
  const active = new Set(
    (await db.membership.findMany({ where: { deactivatedAt: null }, select: { userId: true } })).map((member) => member.userId),
  );
  const { day } = localTime(now, timeZone);
  const doer = (personId: string | null) =>
    personId && active.has(personId) ? personId : (deal.assignedToId ?? by.access.userId);
  const tasks = template.map((step, index) => ({
    workspaceId: by.workspaceId,
    name: step.name,
    dueAt: momentOf(addDays(day, step.days), DUE, timeZone),
    assignedToId: doer(step.personId),
    createdById: by.access.userId,
    teamIds: deal.teamIds,
    recordType: "deal",
    recordId: deal.id,
    step: index + 1,
  }));
  await db.task.createMany({ data: tasks });
  // One message per person, not one per step.
  const subject = { recordType: "deal", recordId: deal.id, label: deal.name };
  await notify(db, by.workspaceId, by.actor, [...new Set(tasks.map((task) => task.assignedToId))], "assigned", subject);
  return tasks.length;
}

export async function readChecklist(by: By, dealId: string): Promise<Checklist> {
  const db = workspaceDb(by.workspaceId);
  const deal = await findReadable(db, by.access, DEFINITIONS.deals, dealId);
  const steps = await db.task.findMany({ where: stepsWhere(dealId), orderBy: [{ step: "asc" }, { createdAt: "asc" }] });
  return {
    steps: steps.map((task) => ({
      ...{ id: task.id, name: task.name, assignedToId: task.assignedToId },
      dueAt: task.dueAt?.toISOString() ?? null,
      doneAt: task.doneAt?.toISOString() ?? null,
    })),
    mayEdit: may(by.access, "deal", "edit", factsOf(deal)),
  };
}

/** For a deal that has no offer on record, such as a rental. */
export async function startChecklist(by: By, dealId: string): Promise<void> {
  await workspaceTx(by.workspaceId, async (db) => {
    const deal = await findEditable(db, by, dealId);
    if (!(await addChecklist(db, by, deal)))
      throw conflict("no_checklist", "This deal has its checklist already, or its pipeline has no steps in the settings.");
  });
}

export const stepChange = z.object({
  done: z.boolean().optional(),
  dueAt: z.iso
    .datetime({ offset: true, error: "Choose a day and time." })
    .transform((value) => new Date(value))
    .optional(),
  assignedToId: z.string().max(40).optional(),
});

const subjectOf = (task: Pick<Task, "id" | "name">) => ({ type: "task", id: task.id, label: task.name });

/** Whoever may change the deal keeps its checklist, also the steps of colleagues. */
export async function changeStep(by: By, dealId: string, taskId: string, input: z.infer<typeof stepChange>): Promise<void> {
  await workspaceTx(by.workspaceId, async (db) => {
    const deal = await findEditable(db, by, dealId);
    const before = await db.task.findFirst({ where: { id: taskId, ...stepsWhere(dealId) } });
    if (!before) throw notFound("This step");
    const { done, dueAt, assignedToId } = input;
    if (assignedToId && assignedToId !== before.assignedToId) {
      if (!reaches(by.access, "assign", assignedToId)) throw forbidden("You cannot give tasks to this person.");
      if (!(await db.membership.count({ where: { userId: assignedToId, deactivatedAt: null } }))) throw notFound("This person");
    }
    const after = await db.task.update({
      where: { id: taskId },
      data: { dueAt, assignedToId, ...(done !== undefined && { doneAt: done ? (before.doneAt ?? new Date()) : null }) },
    });
    const changes = diff(before, after, ["dueAt"]);
    if (Boolean(before.doneAt) !== Boolean(after.doneAt))
      await recordChange(db, by.workspaceId, by.actor, after.doneAt ? "completed" : "reopened", subjectOf(after), changes);
    else if (Object.keys(changes).length) await recordChange(db, by.workspaceId, by.actor, "updated", subjectOf(after), changes);
    if (after.assignedToId !== before.assignedToId) {
      const subject = { recordType: "deal", recordId: deal.id, label: deal.name };
      await notify(db, by.workspaceId, by.actor, [after.assignedToId], "assigned", subject);
    }
  });
}
