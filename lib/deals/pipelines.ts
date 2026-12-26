import type { Pipeline, Prisma, Stage, StageOutcome } from "@prisma/client";
import { z } from "zod";
import type { CrmContext } from "@/lib/access/context";
import type { Tx } from "@/lib/db";
import { workspaceTx } from "@/lib/db";
import { OUTCOMES, type ChecklistStep } from "@/lib/deals/words";
import { diff, recordChange } from "@/lib/history/record";
import { conflict, invalid, notFound } from "@/lib/http/errors";

type By = Pick<CrmContext, "workspaceId" | "actor">;

type StartingStage = [name: string, probability: number, stuckAfterDays: number | null, outcome?: StageOutcome];
type StartingPipeline = { name: string; stages: StartingStage[]; checklist: [name: string, days: number][] };

/** What every workspace starts with. The names are data from then on, so they are not translated. */
const STARTING_PIPELINES: StartingPipeline[] = [
  {
    name: "Selling",
    stages: [
      ["Valuation booked", 10, 7],
      ["Instruction signed", 30, 14],
      ["On the market", 50, 60],
      ["Offer accepted", 75, 14],
      ["Contracts signed", 90, 30],
      ["Sold", 100, null, "WON"],
      ["Lost", 0, null, "LOST"],
    ],
    checklist: [
      ["Send the offer confirmation", 1],
      ["Collect identity documents", 3],
      ["Lawyers instructed on both sides", 5],
      ["Buyer's financing confirmed", 21],
      ["Survey or inspection done", 21],
      ["Contracts signed", 42],
      ["Hand over the keys", 60],
    ],
  },
  {
    name: "Buying",
    stages: [
      ["Looking", 10, 30],
      ["Viewing homes", 25, 21],
      ["Offer made", 50, 7],
      ["Offer accepted", 75, 14],
      ["Contracts signed", 90, 30],
      ["Bought", 100, null, "WON"],
      ["Lost", 0, null, "LOST"],
    ],
    checklist: [
      ["Get the offer confirmation", 1],
      ["Collect identity documents", 3],
      ["Lawyer instructed", 5],
      ["Financing confirmed", 21],
      ["Survey or inspection done", 21],
      ["Contracts signed", 42],
      ["Receive the keys", 60],
    ],
  },
  {
    name: "Rentals",
    stages: [
      ["Enquiry", 10, 7],
      ["Viewing", 30, 14],
      ["Application", 60, 7],
      ["Lease sent", 85, 7],
      ["Rented", 100, null, "WON"],
      ["Lost", 0, null, "LOST"],
    ],
    checklist: [
      ["Collect identity documents", 2],
      ["Check references and income", 5],
      ["Send the lease", 7],
      ["Lease signed", 10],
      ["Deposit received", 10],
      ["Record the condition of the home", 14],
      ["Hand over the keys", 14],
    ],
  },
];

export async function addStartingPipelines(db: Tx, workspaceId: string): Promise<void> {
  for (const [position, { name, stages, checklist }] of STARTING_PIPELINES.entries()) {
    await db.pipeline.create({
      data: {
        ...{ workspaceId, name, position },
        checklist: checklist.map(([step, days]): ChecklistStep => ({ name: step, days, personId: null })),
        stages: {
          create: stages.map(([stage, probability, stuckAfterDays, outcome = "OPEN"], index) => ({
            ...{ workspaceId, name: stage, probability, stuckAfterDays, outcome, position: index },
          })),
        },
      },
    });
  }
}

export type StageRow = Pick<Stage, "id" | "name" | "outcome" | "probability" | "stuckAfterDays">;
export type PipelineRow = {
  id: string;
  name: string;
  archived: boolean;
  stages: StageRow[];
  checklist: ChecklistStep[];
};

export const checklistOf = (pipeline: Pick<Pipeline, "checklist">) => pipeline.checklist as ChecklistStep[];

/** Pipelines in their order, archived ones last. */
export async function readPipelines(db: Tx): Promise<PipelineRow[]> {
  const found = await db.pipeline.findMany({
    include: { stages: { orderBy: [{ position: "asc" }, { id: "asc" }] } },
    orderBy: [{ position: "asc" }, { id: "asc" }],
  });
  return found
    .map((pipeline) => ({
      id: pipeline.id,
      name: pipeline.name,
      archived: pipeline.archivedAt !== null,
      stages: pipeline.stages.map(({ id, name, outcome, probability, stuckAfterDays }) => ({
        ...{ id, name, outcome, probability, stuckAfterDays },
      })),
      checklist: checklistOf(pipeline),
    }))
    .sort((a, b) => Number(a.archived) - Number(b.archived));
}

export async function readLostReasons(db: Tx): Promise<string[]> {
  return (await db.workspace.findFirstOrThrow({ select: { lostReasons: true } })).lostReasons;
}

// ------------------------------------------------------------------------------------------------ Changing them

const id = z.string().max(40);
const label = z.string().trim().min(1, "Enter a name.").max(60);
const days = z.number("Enter a number of days.").int("Enter a whole number of days.").min(1, "At least 1 day.").max(3650);

export const pipelineInput = z.object({
  name: label,
  stages: z
    .array(
      z.object({
        /** Missing for a new stage. */
        id: id.optional(),
        name: label,
        outcome: z.enum(OUTCOMES),
        probability: z.number("Enter a percentage.").int("Enter a whole number.").min(0, "0 to 100.").max(100, "0 to 100."),
        stuckAfterDays: days.nullable(),
      }),
    )
    .max(20),
  checklist: z
    .array(z.object({ name: z.string().trim().min(1, "Enter a name.").max(200), days, personId: id.nullable() }))
    .max(40),
  /** For each removed stage that still has deals: the stage they move to. */
  moves: z.record(id, id).default({}),
});
export type PipelineInput = z.infer<typeof pipelineInput>;

const summary = (name: string, stages: Pick<Stage, "name" | "probability" | "stuckAfterDays">[], checklist: ChecklistStep[]) => ({
  name,
  stages: stages.map((stage) => `${stage.name} (${stage.probability}%, ${stage.stuckAfterDays ?? "no"} days)`),
  checklist: checklist.map((step) => `${step.name} (day ${step.days})`),
});

function checkStages(stages: PipelineInput["stages"]): void {
  for (const [outcome, what] of [
    ["OPEN", "an open stage"],
    ["WON", "a stage for won deals"],
    ["LOST", "a stage for lost deals"],
  ] as const)
    if (!stages.some((stage) => stage.outcome === outcome))
      throw invalid("Check the marked fields.", { stages: `A pipeline needs ${what}.` });
}

async function checkPeople(db: Tx, checklist: ChecklistStep[]): Promise<void> {
  const people = [...new Set(checklist.flatMap((step) => step.personId ?? []))];
  if ((await db.membership.count({ where: { userId: { in: people } } })) !== people.length) throw notFound("One of these people");
}

/** Won is certain and lost is over, whatever was typed. Neither can be stuck. */
const settled = <T extends PipelineInput["stages"][number]>(stage: T): T =>
  stage.outcome === "OPEN" ? stage : { ...stage, probability: stage.outcome === "WON" ? 100 : 0, stuckAfterDays: null };

export async function addPipeline(by: By, name: string): Promise<string> {
  const { workspaceId } = by;
  return workspaceTx(workspaceId, async (db) => {
    const last = await db.pipeline.findFirst({ orderBy: { position: "desc" } });
    const stages = [
      { name: "New", outcome: "OPEN" as const, probability: 10, stuckAfterDays: 14 },
      { name: "Won", outcome: "WON" as const, probability: 100, stuckAfterDays: null },
      { name: "Lost", outcome: "LOST" as const, probability: 0, stuckAfterDays: null },
    ];
    const pipeline = await db.pipeline.create({
      data: {
        ...{ workspaceId, name, position: (last?.position ?? -1) + 1 },
        stages: { create: stages.map((stage, position) => ({ ...stage, workspaceId, position })) },
      },
    });
    await recordChange(db, workspaceId, by.actor, "created", { type: "pipeline", id: pipeline.id, label: name });
    return pipeline.id;
  });
}

/**
 * Saves a pipeline as the form shows it. A stage that is gone from the form is removed, but never with deals in it:
 * without a stage to move them to, the answer says which stages those are and how many deals they hold.
 */
export async function savePipeline(by: By, pipelineId: string, input: PipelineInput): Promise<void> {
  const { workspaceId } = by;
  const stages = input.stages.map(settled);
  checkStages(stages);
  await workspaceTx(workspaceId, async (db) => {
    const before = await db.pipeline.findFirst({
      where: { id: pipelineId },
      include: { stages: { orderBy: { position: "asc" }, include: { _count: { select: { deals: true } } } } },
    });
    if (!before) throw notFound("This pipeline");
    await checkPeople(db, input.checklist);
    const known = new Map(before.stages.map((stage) => [stage.id, stage]));
    for (const stage of stages) {
      if (!stage.id) continue;
      const old = known.get(stage.id);
      if (!old) throw conflict("stage_gone", "Someone else changed this pipeline. Open it again to see the change.");
      if (old.outcome !== stage.outcome && old._count.deals)
        throw invalid("Check the marked fields.", {
          stages: `${old.name} has deals, so it stays ${old.outcome === "OPEN" ? "open" : old.outcome.toLowerCase()}.`,
        });
    }
    const removed = before.stages.filter((stage) => !stages.some((entry) => entry.id === stage.id));
    const used = removed.filter((stage) => stage._count.deals > 0);
    const target = (stage: Stage) => stages.find((entry) => entry.id && entry.id === input.moves[stage.id]);
    const open = used.filter((stage) => target(stage)?.outcome !== stage.outcome);
    if (open.length)
      throw conflict("stage_in_use", "Choose where the deals of the removed stage go.", {
        stages: open.map((stage) => ({ id: stage.id, name: stage.name, outcome: stage.outcome, deals: stage._count.deals })),
      });
    for (const stage of used) {
      const to = target(stage)!;
      for (const deal of await db.deal.findMany({ where: { stageId: stage.id }, select: { id: true, name: true } }))
        await recordChange(
          db,
          workspaceId,
          by.actor,
          "updated",
          { type: "deal", id: deal.id, label: deal.name },
          { stage: { from: stage.name, to: to.name } },
        );
      await db.deal.updateMany({ where: { stageId: stage.id }, data: { stageId: to.id, stageSince: new Date() } });
    }
    await db.stage.deleteMany({ where: { id: { in: removed.map((stage) => stage.id) } } });
    for (const [position, { id: stageId, ...stage }] of stages.entries()) {
      const data = { ...stage, position };
      if (stageId) await db.stage.update({ where: { id: stageId }, data });
      else await db.stage.create({ data: { ...data, workspaceId, pipelineId } });
    }
    await db.pipeline.update({
      where: { id: pipelineId },
      data: { name: input.name, checklist: input.checklist as Prisma.InputJsonValue },
    });
    const changes = diff(summary(before.name, before.stages, checklistOf(before)), summary(input.name, stages, input.checklist));
    if (Object.keys(changes).length)
      await recordChange(db, workspaceId, by.actor, "updated", { type: "pipeline", id: pipelineId, label: input.name }, changes);
  });
}

/** An archived pipeline takes no new deals. Those it has stay as they are. */
export async function archivePipeline(by: By, pipelineId: string, archived: boolean): Promise<void> {
  await workspaceTx(by.workspaceId, async (db) => {
    const pipeline = await db.pipeline.findFirst({ where: { id: pipelineId } });
    if (!pipeline) throw notFound("This pipeline");
    if ((pipeline.archivedAt !== null) === archived) return;
    if (archived && (await db.pipeline.count({ where: { archivedAt: null } })) === 1)
      throw conflict("last_pipeline", "This is the only pipeline in use. Add another one first.");
    await db.pipeline.update({ where: { id: pipelineId }, data: { archivedAt: archived ? new Date() : null } });
    const subject = { type: "pipeline", id: pipelineId, label: pipeline.name };
    await recordChange(db, by.workspaceId, by.actor, archived ? "archived" : "restored", subject);
  });
}

export const orderInput = z.object({ ids: z.array(id).min(1).max(200) });

export async function orderPipelines(by: By, ids: string[]): Promise<void> {
  await workspaceTx(by.workspaceId, async (db) => {
    const known = (await db.pipeline.findMany({ select: { id: true } })).map((pipeline) => pipeline.id);
    const wanted = [...new Set(ids)].filter((entry) => known.includes(entry));
    for (const [position, entry] of [...wanted, ...known.filter((other) => !wanted.includes(other))].entries())
      await db.pipeline.update({ where: { id: entry }, data: { position } });
  });
}

export const reasonsInput = z.object({
  reasons: z.array(z.string().trim().min(1).max(100)).min(1, "Keep at least one reason.").max(50),
});

export async function saveLostReasons(by: By, reasons: string[]): Promise<void> {
  const { workspaceId } = by;
  await workspaceTx(workspaceId, async (db) => {
    const before = await readLostReasons(db);
    const lostReasons = [...new Set(reasons)];
    const changes = diff({ lostReasons: before }, { lostReasons });
    if (!Object.keys(changes).length) return;
    await db.workspace.update({ where: { id: workspaceId }, data: { lostReasons } });
    await recordChange(
      db,
      workspaceId,
      by.actor,
      "settings",
      { type: "workspace", id: workspaceId, label: "Reasons for lost deals" },
      changes,
    );
  });
}
