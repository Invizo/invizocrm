import type { Prisma } from "@prisma/client";
import { z } from "zod";
import { workspaceDb, workspaceTx } from "@/lib/db";
import { recordChange } from "@/lib/history/record";
import { forbidden, notFound } from "@/lib/http/errors";
import type { By } from "@/lib/records/engine";
import { readDealResults, type DealResults } from "@/lib/results/deals";
import { readEnquiries, type Enquiry } from "@/lib/results/enquiries";
import { DEFAULT_GOAL, type Estimate, type Goal } from "@/lib/results/figures";
import { PERIODS, spanOf, todayIn, type Span } from "@/lib/results/periods";
import { scopeOf, type Colleague, type Scope, type Viewer } from "@/lib/results/scope";
import { workspaceSupportSettings } from "@/lib/support/effective-settings";
import type { BusinessHours } from "@/lib/support/targets";
import { branchChoices, branchFilter } from "@/lib/workspace/branches";
import { readWaiting, type Waiting } from "@/lib/today/today";

export const resultsQuery = z.object({
  period: z.enum(PERIODS).catch("month"),
  /** "all" or one colleague. */
  agent: z.string().max(40).catch("all"),
  /** "all" or one office. */
  branch: z.string().max(40).catch("all"),
});
export type ResultsQuery = z.infer<typeof resultsQuery>;

const goalSchema = z.object({
  share: z.number().int().min(1).max(100),
  minutes: z.number().int().min(1).max(1440),
  from: z.iso.date().nullable().default(null),
  until: z.iso.date().nullable().default(null),
});
const estimateSchema = z.object({ fee: z.number().positive().max(1e9), rate: z.number().positive().max(100) });

export const settingsInput = z
  .object({
    goal: goalSchema.refine((goal) => !goal.from || !goal.until || goal.from <= goal.until, {
      message: "The last day is before the first one.",
      path: ["until"],
    }),
    estimate: estimateSchema.nullable(),
    summaryTo: z.array(z.string().max(40)).max(200),
  })
  .partial();

export type Common = {
  /** The people the viewer may choose between. With one there is nothing to choose. */
  people: Colleague[];
  names: Record<string, string>;
  /** Only the viewer's own work. */
  own: boolean;
  span: Span;
  before: Span;
  /** The day the workspace began, when it lies within the period. */
  startedOn: string | null;
};

export type EnquiryResults = Common & {
  list: Enquiry[];
  before_: { count: number; answered: number; timed: number[] };
  waiting: Waiting[];
  goal: Goal;
  /** The enquiries of the goal's own days, when it has some. */
  goalList: Enquiry[] | null;
  estimate: Estimate | null;
  mayChange: boolean;
  /** Who gets the monthly summary. Only told to people who may change it. */
  summaryTo: string[];
  hours: BusinessHours;
  hasExamples: boolean;
};

async function narrowed(
  viewer: Viewer,
  { agent, branch }: Pick<ResultsQuery, "agent" | "branch">,
): Promise<{ scope: Scope; whole: Scope }> {
  const whole = await scopeOf(viewer);
  if (branch !== "all") {
    const db = workspaceDb(viewer.workspaceId);
    if (!(await branchChoices(db, viewer.access)).some((entry) => entry.id === branch)) throw notFound("This branch");
    whole.branch = await branchFilter(db, branch);
  }
  if (agent === "all") return { scope: whole, whole };
  if (!whole.people.some((person) => person.id === agent)) throw notFound("This person");
  return { scope: { ...whole, all: false, nobody: false, ids: whole.ids.filter((id) => id === agent) }, whole };
}

async function common(viewer: Viewer, whole: Scope, query: ResultsQuery): Promise<Common> {
  const { now, before } = spanOf(query.period, todayIn(viewer.workspace.timeZone));
  const workspace = await workspaceDb(viewer.workspaceId).workspace.findUniqueOrThrow({
    where: { id: viewer.workspaceId },
    select: { createdAt: true },
  });
  const startedOn = todayIn(viewer.workspace.timeZone, workspace.createdAt);
  return {
    people: whole.people,
    names: Object.fromEntries(whole.people.map((person) => [person.id, person.name])),
    own: whole.people.length <= 1,
    ...{ span: now, before },
    startedOn: startedOn > before.from ? startedOn : null,
  };
}

/** A colleague's conversations are found by whoever answered them, so one person is filtered from the list itself. */
const ofAgent = (list: Enquiry[], agent: string) => (agent === "all" ? list : list.filter((entry) => entry.agentId === agent));

export async function readResultSettings(
  workspaceId: string,
): Promise<{ goal: Goal; estimate: Estimate | null; summaryTo: string[] }> {
  const row = await workspaceDb(workspaceId).workspace.findUniqueOrThrow({
    where: { id: workspaceId },
    select: { resultsGoal: true, resultsFigures: true, summaryUserIds: true },
  });
  return {
    goal: goalSchema.safeParse(row.resultsGoal).data ?? DEFAULT_GOAL,
    estimate: estimateSchema.safeParse(row.resultsFigures).data ?? null,
    summaryTo: row.summaryUserIds,
  };
}

export async function enquiryResults(by: By & Viewer, query: ResultsQuery): Promise<EnquiryResults> {
  const { scope, whole } = await narrowed(by, query);
  const shared = await common(by, whole, query);
  const { goal, estimate, summaryTo } = await readResultSettings(by.workspaceId);
  const read = async (span: Span) => ofAgent(await readEnquiries(by, scope, span), query.agent);
  const goalSpan = goal.from || goal.until ? goalDays(goal, shared.span) : null;
  const [list, before, goalList, waiting, support, example] = await Promise.all([
    read(shared.span),
    read(shared.before),
    goalSpan ? read(goalSpan) : null,
    workspaceTx(by.workspaceId, (db) => readWaiting(db, by, new Date(), scope)),
    workspaceSupportSettings(by.workspaceId),
    workspaceDb(by.workspaceId).exampleRecord.findFirst({ select: { recordId: true } }),
  ]);
  const answered = before.filter((entry) => entry.by !== null && !entry.typed);
  return {
    ...shared,
    list,
    before_: {
      count: before.length,
      answered: answered.length,
      timed: answered.flatMap((entry) => (entry.wait === null ? [] : [entry.wait])),
    },
    ...{ goal, goalList, estimate, waiting: waiting.waiting.slice(0, 50) },
    mayChange: by.access.admin,
    summaryTo: by.access.admin ? summaryTo : [],
    hours: support.hours,
    hasExamples: Boolean(example),
  };
}

const goalDays = (goal: Goal, span: Span): Span => ({
  from: goal.from ?? span.from,
  to: goal.until ? new Date(Date.parse(goal.until) + 86_400_000).toISOString().slice(0, 10) : span.to,
});

export async function dealResults(viewer: Viewer, query: ResultsQuery): Promise<Common & DealResults> {
  const { scope, whole } = await narrowed(viewer, query);
  const shared = await common(viewer, whole, query);
  return { ...shared, ...(await readDealResults(viewer, scope, shared.span)) };
}

export async function saveResultSettings(by: By, input: z.infer<typeof settingsInput>): Promise<void> {
  if (!by.access.admin) throw forbidden();
  const before = await readResultSettings(by.workspaceId);
  const words = (goal: Goal) =>
    `${goal.share}% within ${goal.minutes} minutes${goal.from || goal.until ? `, ${goal.from ?? "start"} to ${goal.until ?? "now"}` : ""}`;
  const value = (estimate: Estimate | null) => (estimate ? `${estimate.fee}, ${estimate.rate}%` : null);
  await workspaceTx(by.workspaceId, async (db) => {
    const people = input.summaryTo && [...new Set(input.summaryTo)];
    const chosen = people
      ? await db.membership.findMany({
          where: { userId: { in: people }, deactivatedAt: null },
          select: { userId: true, user: { select: { name: true, email: true } } },
        })
      : [];
    if (people && chosen.length !== people.length) throw notFound("One of these people");
    await db.workspace.update({
      where: { id: by.workspaceId },
      data: {
        ...(input.goal ? { resultsGoal: input.goal } : {}),
        ...(people ? { summaryUserIds: people } : {}),
        ...(input.estimate === undefined ? {} : { resultsFigures: (input.estimate ?? {}) as Prisma.InputJsonValue }),
      },
    });
    const changes = {
      ...(people && people.join() !== before.summaryTo.join()
        ? { "Monthly summary goes to": { from: null, to: chosen.map((entry) => entry.user.name || entry.user.email).join(", ") } }
        : {}),
      ...(input.goal ? { "Goal for answers": { from: words(before.goal), to: words(input.goal) } } : {}),
      ...(input.estimate === undefined
        ? {}
        : { "Value of an enquiry": { from: value(before.estimate), to: value(input.estimate) } }),
    };
    if (Object.keys(changes).length)
      await recordChange(
        db,
        by.workspaceId,
        by.actor,
        "updated",
        { type: "workspace", id: by.workspaceId, label: "Results" },
        changes,
      );
  });
}
