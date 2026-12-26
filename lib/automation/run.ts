import { Prisma, type Rule, type RuleRun } from "@prisma/client";
import { fits, recordNow, type RecordNow } from "@/lib/automation/facts";
import { wakeRules } from "@/lib/automation/signals";
import { planStep, type About, type Plan } from "@/lib/automation/steps";
import { ruleShape, type Cause, type RuleShape, type RuleType, type StepResult } from "@/lib/automation/types";
import { systemDb, workspaceDb, workspaceTx, type Tx } from "@/lib/db";
import { recordChange, SYSTEM_ACTOR } from "@/lib/history/record";
import { ApiError } from "@/lib/http/errors";
import { sendingPaused } from "@/lib/operations/pause";
import { notify } from "@/lib/records/notifications";

/**
 * Runs rules. Everything a run needs stands in the database: the queue only says "look now", and a sweep looks every
 * minute anyway, so a restart in the middle of a wait loses nothing. Each step and the note that it was done are one
 * transaction, so a step happens once or not at all.
 */

const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
const DAY = 24 * HOUR;
/** More than this is not a plan, it is two rules answering each other. */
export const MOST_PER_RECORD = 20;
export const MOST_PER_RULE = 500;
const MOST_TRIES = 3;
/** One call works this long at most; the sweep goes on with the rest. */
const ROUND_MS = 4 * MINUTE;

const json = (value: unknown) => value as Prisma.InputJsonValue;
const resultsOf = (run: Pick<RuleRun, "results">) => run.results as unknown as StepResult[];
export const shapeOf = (rule: Pick<Rule, "recordType" | "trigger" | "conditions" | "steps">): RuleShape =>
  ruleShape.parse({ recordType: rule.recordType, trigger: rule.trigger, conditions: rule.conditions, steps: rule.steps });

/** Ends waiting runs and writes down why. */
export async function stopRuns(db: Tx, where: Prisma.RuleRunWhereInput, code: string, name = ""): Promise<void> {
  const runs = await db.ruleRun.findMany({ where: { ...where, status: "WAITING" } });
  for (const run of runs) await finish(db, run, "STOPPED", code, name ? { name } : {});
}

async function finish(db: Tx, run: RuleRun, status: "DONE" | "STOPPED", code?: string, values: Record<string, string> = {}) {
  const now = new Date();
  const end: StepResult[] = code ? [{ step: run.step, do: "end", state: "skipped", code, values, at: now.toISOString() }] : [];
  await db.ruleRun.updateMany({
    where: { id: run.id, status: "WAITING" },
    data: { status, finishedAt: now, results: json([...resultsOf(run), ...end]) },
  });
}

/** Switches off every rule of the circle and tells the people who can repair it. */
async function trip(db: Tx, rule: Rule, chain: string[], stopText: "record" | "rule", label: string): Promise<void> {
  const rules = await db.rule.findMany({ where: { id: { in: [...chain, rule.id] }, enabled: true } });
  const admins = await db.membership.findMany({ where: { kind: "ADMIN", deactivatedAt: null }, select: { userId: true } });
  for (const { id, name, ownerId } of rules) {
    await db.rule.update({ where: { id }, data: { enabled: false, stoppedAt: new Date(), stopText } });
    await stopRuns(db, { ruleId: id }, "limit");
    await recordChange(
      db,
      rule.workspaceId,
      SYSTEM_ACTOR,
      "updated",
      { type: "rule", id, label: name },
      {
        enabled: { from: true, to: false },
        reason: { from: null, to: stopText === "record" ? `Too many runs for ${label} in an hour` : "Too many runs in an hour" },
      },
    );
    const told = [...new Set([...admins.map((admin) => admin.userId), ...(ownerId ? [ownerId] : [])])];
    await notify(db, rule.workspaceId, SYSTEM_ACTOR, told, "rule_stopped", { recordType: "rule", recordId: id, label: name });
  }
}

type Start = { occasion: string; record: RecordNow; cause: Cause; chain?: string[] };
/** Starts a rule for one occasion, once, when its conditions hold and it is within the limits. */
export async function startRun(db: Tx, rule: Rule, { occasion, record, cause, chain = [] }: Start): Promise<boolean> {
  // A rule does not answer its own change.
  if (chain.at(-1) === rule.id) return false;
  const shape = shapeOf(rule);
  if (!shape.steps.length || !fits(record, shape.conditions)) return false;
  if (await db.ruleRun.findFirst({ where: { ruleId: rule.id, occasion }, select: { id: true } })) return false;
  const lately = { ruleId: rule.id, createdAt: { gt: new Date(Date.now() - HOUR) } };
  if ((await db.ruleRun.count({ where: { ...lately, recordType: record.type, recordId: record.id } })) >= MOST_PER_RECORD) {
    await trip(db, rule, chain, "record", record.label);
    return false;
  }
  if ((await db.ruleRun.count({ where: lately })) >= MOST_PER_RULE) {
    await trip(db, rule, chain, "rule", record.label);
    return false;
  }
  const { count } = await db.ruleRun.createMany({
    data: [
      {
        ...{ workspaceId: rule.workspaceId, ruleId: rule.id, occasion, version: rule.version },
        ...{ recordType: record.type, recordId: record.id, recordLabel: record.label.slice(0, 200) },
        ...{ definition: json({ ...shape, name: rule.name }), cause: json(cause), chain: [...chain, rule.id] },
      },
    ],
    skipDuplicates: true,
  });
  return count > 0;
}

type Told = { by?: string; result?: string; fields?: Record<string, { from: unknown; to: unknown }> };
const same = (a: unknown, b: unknown) => String(a).toLowerCase() === String(b).toLowerCase();
const short = (value: unknown) => (value === null || value === undefined ? undefined : String(value).slice(0, 200));

/** The cause of a run when this rule listens to this signal, otherwise null. */
function causeOf(shape: RuleShape, signal: { kind: string; changes: Prisma.JsonValue; createdAt: Date }): Cause | null {
  const { trigger } = shape;
  const told = signal.changes as Told;
  const cause: Cause = { on: trigger.on, at: signal.createdAt.toISOString(), by: told.by };
  if (trigger.on !== signal.kind) return null;
  if (trigger.on === "call") return trigger.result && trigger.result !== told.result ? null : { ...cause, to: told.result };
  if (trigger.on !== "changed" || !trigger.field) return cause;
  const change = told.fields?.[trigger.field];
  if (!change || (trigger.to && !same(change.to, trigger.to))) return null;
  return { ...cause, field: trigger.field, from: short(change.from), to: short(change.to) };
}

/** Takes the oldest signal after `after` and starts what it starts. */
async function readSignal(workspaceId: string, after: Date): Promise<Date | null> {
  let at: { id: string; createdAt: Date } | undefined;
  try {
    return await workspaceTx(workspaceId, async (db) => {
      [at] = await db.$queryRaw<{ id: string; createdAt: Date }[]>`
        SELECT "id", "createdAt" FROM "RuleSignal"
        WHERE "createdAt" > (${after}::timestamptz AT TIME ZONE 'UTC')
        ORDER BY "createdAt" LIMIT 1 FOR UPDATE SKIP LOCKED`;
      if (!at) return null;
      const signal = await db.ruleSignal.findFirstOrThrow({ where: { id: at.id } });
      const rules = await db.rule.findMany({
        where: { enabled: true, recordType: signal.recordType, enabledAt: { lte: signal.createdAt } },
        orderBy: { createdAt: "asc" },
      });
      const record = rules.length ? await recordNow(db, signal.recordType as RuleType, signal.recordId) : null;
      const from = signal.runId ? await db.ruleRun.findFirst({ where: { id: signal.runId }, select: { chain: true } }) : null;
      for (const rule of record ? rules : []) {
        const cause = causeOf(shapeOf(rule), signal);
        const occasion = signal.onceKey ?? signal.id;
        if (cause) await startRun(db, rule, { occasion, record: record!, cause, chain: from?.chain });
      }
      await db.ruleSignal.delete({ where: { id: signal.id } });
      // Two signals can carry the same moment; what is left of it is found again by going back a little.
      return new Date(signal.createdAt.getTime() - 1);
    });
  } catch (error) {
    if (!at) throw error;
    console.warn("[rules] could not read a signal", error instanceof Error ? error.message : "");
    // The sweep tries again. What cannot be read for an hour is let go, so it does not hold up the others for ever.
    if (Date.now() - at.createdAt.getTime() > HOUR)
      await workspaceDb(workspaceId).ruleSignal.deleteMany({ where: { id: at.id } });
    return at.createdAt;
  }
}

/** Why a waiting run has nothing left to do, or null. */
function overBecause(shape: RuleShape, cause: Cause, record: RecordNow | null, run: RuleRun): string | null {
  if (!record) return "record_gone";
  const aboutStatus =
    (shape.trigger.on === "changed" && shape.trigger.field === "eventStatus") ||
    shape.conditions.some((entry) => entry.field === "eventStatus");
  if (record.type === "event" && record.values.eventStatus === "CANCELLED" && !aboutStatus) return "cancelled";
  if (cause.on === "time" && cause.field && record.moments[cause.field]?.toISOString() !== cause.at) return "moved";
  if (shape.steps[run.step - 1]?.do !== "wait") return null;
  const mine = resultsOf(run).flatMap((result) => (result.field ? [result.field] : []));
  return fits(record, shape.conditions, mine) ? null : "conditions";
}

/** Does the next step of a run. Answers whether there was one to do. */
async function advance(workspaceId: string, runId: string): Promise<boolean> {
  let run: RuleRun | undefined;
  let kind: StepResult["do"] = "end";
  const after: (() => Promise<void>)[] = [];
  try {
    await workspaceTx(
      workspaceId,
      async (db) => {
        const [mine] = await db.$queryRaw<{ id: string }[]>`
          SELECT "id" FROM "RuleRun" WHERE "id" = ${runId} AND "status" = 'WAITING'
          AND "dueAt" <= (${new Date()}::timestamptz AT TIME ZONE 'UTC') FOR UPDATE SKIP LOCKED`;
        if (!mine) return;
        run = await db.ruleRun.findFirstOrThrow({ where: { id: runId } });
        const { name, ...stored } = run.definition as unknown as RuleShape & { name: string };
        const shape = ruleShape.parse(stored);
        const step = shape.steps[run.step];
        if (!step) return finish(db, run, "DONE");
        kind = step.do;
        const record = await recordNow(db, run.recordType as RuleType, run.recordId);
        const over = overBecause(shape, run.cause as Cause, record, run);
        if (over) return finish(db, run, "STOPPED", over);
        if (step.do === "send" && (await sendingPaused(workspaceId))) {
          await db.ruleRun.update({ where: { id: runId }, data: { dueAt: new Date(Date.now() + 10 * MINUTE) } });
          return;
        }
        const about: About = {
          ...{ workspaceId, runId, index: run.step, ruleId: run.ruleId, ruleName: name, chain: run.chain },
        };
        const plans = await planStep(db, about, record!, step);
        for (const plan of plans) {
          const later = await plan.act?.();
          if (later) after.push(later);
        }
        const now = new Date();
        const last = run.step + 1 >= shape.steps.length;
        const results = [...resultsOf(run), ...plans.map((plan) => resultOf(plan, run!.step, step.do, now))];
        await db.ruleRun.update({
          where: { id: runId },
          data: {
            ...{ step: run.step + 1, tries: 0, results: json(results) },
            dueAt: step.do === "wait" ? new Date(now.getTime() + step.minutes * MINUTE) : now,
            ...(last && { status: "DONE", finishedAt: now }),
          },
        });
      },
      { timeout: 30_000 },
    );
  } catch (error) {
    if (!run) throw error;
    await failed(workspaceId, run, kind, error);
    return true;
  }
  for (const work of after)
    await work().catch((error: unknown) => console.warn("[rules] follow-up failed", error instanceof Error ? error.message : ""));
  return Boolean(run);
}

export const resultOf = (plan: Plan, step: number, kind: StepResult["do"], at: Date): StepResult => ({
  ...{ step, do: kind, state: plan.state, code: plan.code, values: plan.values ?? {}, at: at.toISOString() },
  ...(plan.field && plan.state === "done" && { field: plan.field }),
});

/** A refusal ends the run at once, anything else is tried again with growing pauses. */
async function failed(workspaceId: string, run: RuleRun, kind: StepResult["do"], error: unknown): Promise<void> {
  const refused = error instanceof ApiError;
  const tries = run.tries + 1;
  if (!refused) console.error("[rules] a step failed", error instanceof Error ? error.message : "");
  const now = new Date();
  const final = refused || tries >= MOST_TRIES;
  const values: Record<string, string> = refused ? { reason: error.message } : {};
  const plan: Plan = { state: "failed", code: refused ? "refused" : "broke", values };
  await workspaceDb(workspaceId).ruleRun.updateMany({
    where: { id: run.id, status: "WAITING", step: run.step },
    data: final
      ? { status: "FAILED", finishedAt: now, tries, results: json([...resultsOf(run), resultOf(plan, run.step, kind, now)]) }
      : { tries, dueAt: new Date(now.getTime() + 2 ** tries * MINUTE) },
  });
}

/** Everything that is due in a workspace. */
export async function runRules(workspaceId: string): Promise<{ steps: number }> {
  const until = Date.now() + ROUND_MS;
  let steps = 0;
  for (let after: Date | null = new Date(0); after && Date.now() < until;) after = await readSignal(workspaceId, after);
  while (Date.now() < until) {
    const due = await workspaceDb(workspaceId).ruleRun.findMany({
      where: { status: "WAITING", dueAt: { lte: new Date() } },
      orderBy: { dueAt: "asc" },
      select: { id: true },
      take: 50,
    });
    let moved = 0;
    for (const { id } of due) if (await advance(workspaceId, id)) moved += 1;
    steps += moved;
    // Nothing moved: another worker has them.
    if (!moved) break;
  }
  return { steps };
}

type Dated = { findMany(args: object): Promise<{ id: string }[]> };
const DAYS_ONLY = ["closeOn", "moveDate"];

/** Records whose moment came within the last day. A worker that was off for longer does not send yesterday's news. */
async function startByClock(rule: Rule, now: Date): Promise<void> {
  const shape = shapeOf(rule);
  const { trigger } = shape;
  if (trigger.on !== "time") return;
  const { field } = trigger;
  const shift = trigger.minutes * MINUTE;
  const db = workspaceDb(rule.workspaceId);
  const slack = DAYS_ONLY.includes(field) ? 2 * DAY : 0;
  const from = new Date(now.getTime() - shift - DAY - slack);
  const to = new Date(now.getTime() - shift + slack);
  const rows = await (db[rule.recordType as "event"] as unknown as Dated).findMany({
    where: { [field]: { gte: from, lte: to } },
    orderBy: { [field]: "desc" },
    select: { id: true },
    take: 2000,
  });
  const type = rule.recordType as RuleType;
  for (const { id } of rows) {
    await workspaceTx(rule.workspaceId, async (tx) => {
      const record = await recordNow(tx, type, id);
      const moment = record?.moments[field];
      if (!record || !moment) return;
      const due = moment.getTime() + shift;
      if (due > now.getTime() || due < now.getTime() - DAY || due < (rule.enabledAt?.getTime() ?? Infinity)) return;
      // "Two hours before" makes no sense once it has begun, or for a viewing booked an hour ahead.
      if (shift < 0 && moment <= now) return;
      if (type === "event") {
        const { timeSetAt, status } = await tx.event.findFirstOrThrow({ where: { id } });
        const aboutStatus = shape.conditions.some((entry) => entry.field === "eventStatus");
        if ((shift < 0 && timeSetAt.getTime() > due) || (status === "CANCELLED" && !aboutStatus)) return;
      }
      const cause: Cause = { on: "time", at: moment.toISOString(), field };
      await startRun(tx, rule, { occasion: `${id}:${moment.toISOString()}`, record, cause });
    });
  }
}

/** Every minute: rules that go by the clock, waits that are over, and signals nobody was woken for. */
export async function sweepRules(now = new Date()): Promise<{ workspaces: number }> {
  const db = systemDb();
  const clock = await db.rule.findMany({
    where: { enabled: true, enabledAt: { not: null }, trigger: { path: ["on"], equals: "time" } },
  });
  for (const rule of clock)
    await startByClock(rule, now).catch((error: unknown) =>
      console.warn("[rules] could not go by the clock", error instanceof Error ? error.message : ""),
    );
  const [due, signals] = await Promise.all([
    db.ruleRun.findMany({
      where: { status: "WAITING", dueAt: { lte: new Date() } },
      distinct: ["workspaceId"],
      select: { workspaceId: true },
    }),
    db.ruleSignal.findMany({ distinct: ["workspaceId"], select: { workspaceId: true } }),
  ]);
  const workspaces = new Set([...due, ...signals].map((row) => row.workspaceId));
  for (const workspaceId of workspaces) wakeRules(workspaceId);
  return { workspaces: workspaces.size };
}
