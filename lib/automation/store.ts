import type { Prisma, Rule, RuleRun } from "@prisma/client";
import type { CrmContext } from "@/lib/access/context";
import { requireSettings } from "@/lib/access/require";
import { holds, recordNow } from "@/lib/automation/facts";
import { MOST_PER_RECORD, MOST_PER_RULE, resultOf, shapeOf, stopRuns } from "@/lib/automation/run";
import { wakeRules } from "@/lib/automation/signals";
import {
  blocksOf,
  placeholder,
  STARTER_CHANNELS,
  STARTER_KEYS,
  STARTER_TEMPLATES,
  STARTERS,
  starterTemplateNames,
  type StarterKey,
} from "@/lib/automation/starters";
import { planStep, type About } from "@/lib/automation/steps";
import {
  ruleShape,
  SEND_CHANNELS,
  type Cause,
  type RuleInput,
  type RuleNames,
  type RuleShape,
  type RuleType,
  type RunState,
  type SendChannel,
  type StepResult,
} from "@/lib/automation/types";
import { workspaceDb, workspaceTx, type Tx } from "@/lib/db";
import { diff, recordChange } from "@/lib/history/record";
import { conflict, invalid, notFound } from "@/lib/http/errors";
import { definitionFor } from "@/lib/records/definitions";
import { automation } from "@/messages/en/automation";

type By = Pick<CrmContext, "workspaceId" | "access" | "actor">;
const json = (value: unknown) => value as Prisma.InputJsonValue;
const WEEK_MS = 7 * 86_400_000;

export type RuleView = RuleShape & {
  id: string;
  name: string;
  enabled: boolean;
  version: number;
  stopped: "record" | "rule" | null;
  updatedBy: string;
  updatedAt: string;
  runsWeek: number;
  waiting: number;
};
export type AutomationView = {
  rules: RuleView[];
  /** Ready-made rules that nobody added yet. */
  starters: { key: StarterKey; shape: RuleShape }[];
  names: RuleNames;
  limits: { record: number; rule: number };
};

async function namesOf(db: Tx): Promise<RuleNames> {
  const [people, pipelines, templates, rules, endpoints] = await Promise.all([
    db.membership.findMany({
      where: { deactivatedAt: null },
      select: { userId: true, user: { select: { name: true } } },
      orderBy: { user: { name: "asc" } },
    }),
    db.pipeline.findMany({
      where: { archivedAt: null },
      include: { stages: { orderBy: { position: "asc" } } },
      orderBy: { position: "asc" },
    }),
    db.messageTemplate.findMany({
      where: { ownerId: null, OR: [{ channel: { not: "WHATSAPP" } }, { channel: "WHATSAPP", state: "approved" }] },
      select: { id: true, name: true, channel: true },
      orderBy: { name: "asc" },
    }),
    db.rule.findMany({ orderBy: { name: "asc" } }),
    db.supportEventEndpoint.findMany({
      where: { kind: "webhook", active: true },
      select: { id: true, name: true },
      orderBy: { name: "asc" },
    }),
  ]);
  return {
    people: people.map((entry) => ({ id: entry.userId, name: entry.user.name })),
    stages: pipelines.flatMap((pipeline) =>
      pipeline.stages.map(({ id, name }) => ({ id, name: pipelines.length > 1 ? `${pipeline.name}: ${name}` : name })),
    ),
    templates,
    rules: rules.map(({ id, name, recordType, trigger }) => ({
      ...{ id, name, recordType },
      called: (trigger as { on?: string }).on === "rule",
    })),
    endpoints,
  };
}

export async function listRules(by: By): Promise<AutomationView> {
  requireSettings(by, "workspace");
  const db = workspaceDb(by.workspaceId);
  const [rows, names, lately, waiting] = await Promise.all([
    db.rule.findMany({ orderBy: [{ createdAt: "asc" }, { id: "asc" }] }),
    namesOf(db),
    db.ruleRun.groupBy({ by: ["ruleId"], where: { createdAt: { gt: new Date(Date.now() - WEEK_MS) } }, _count: true }),
    db.ruleRun.groupBy({ by: ["ruleId"], where: { status: "WAITING" }, _count: true }),
  ]);
  const count = (list: { ruleId: string; _count: number }[], id: string) =>
    list.find((entry) => entry.ruleId === id)?._count ?? 0;
  const used = new Set(rows.map((row) => row.starter));
  return {
    rules: rows.map((row) => ({
      ...shapeOf(row),
      ...{ id: row.id, name: row.name, enabled: row.enabled, version: row.version },
      stopped: row.stoppedAt ? (row.stopText as "record" | "rule") : null,
      ...{ updatedBy: row.updatedBy, updatedAt: row.updatedAt.toISOString() },
      ...{ runsWeek: count(lately, row.id), waiting: count(waiting, row.id) },
    })),
    starters: STARTER_KEYS.filter((key) => !used.has(key)).map((key) => ({ key, shape: STARTERS[key] as RuleShape })),
    names: { ...names, templates: [...names.templates, ...starterTemplateNames()] },
    limits: { record: MOST_PER_RECORD, rule: MOST_PER_RULE },
  };
}

/** What a rule names must be there, in this workspace, and fit the step. */
async function checkNames(db: Tx, input: RuleShape, ownId: string | null): Promise<void> {
  const names = await namesOf(db);
  const has = (list: { id: string }[], id: string) => list.some((entry) => entry.id === id);
  const wrong: Record<string, string> = {};
  if (input.trigger.on === "changed" && input.trigger.field === "stageId" && input.trigger.to)
    if (!has(names.stages, input.trigger.to)) wrong["trigger.to"] = "Choose a value.";
  input.conditions.forEach((entry, i) => {
    if (entry.op !== "is" && entry.op !== "isNot") return;
    const list = entry.field === "stageId" ? names.stages : entry.field === "agent" ? names.people : null;
    if (list && !has(list, String(entry.value))) wrong[`conditions.${i}.value`] = "Choose a value.";
  });
  input.steps.forEach((step, i) => {
    if ("who" in step && !["agent", "admins"].includes(step.who) && !has(names.people, step.who))
      wrong[`steps.${i}.who`] = "Choose a person.";
    if (step.do === "task" && step.who === "admins") wrong[`steps.${i}.who`] = "Choose one person.";
    if (step.do === "assign" && !has(names.people, step.who)) wrong[`steps.${i}.who`] = "Choose a person.";
    if (step.do === "webhook" && !has(names.endpoints, step.endpointId)) wrong[`steps.${i}.endpointId`] = "Choose a webhook.";
    if (step.do === "rule") {
      const other = names.rules.find((entry) => entry.id === step.ruleId);
      if (!other || other.id === ownId || other.recordType !== input.recordType)
        wrong[`steps.${i}.ruleId`] = "Choose another rule about the same kind of record.";
    }
    if (step.do === "send")
      for (const channel of SEND_CHANNELS) {
        const id = step.templates[channel];
        if (id && !names.templates.some((entry) => entry.id === id && entry.channel === channel))
          wrong[`steps.${i}.templates`] = "Choose a template that is still there.";
      }
  });
  if (Object.keys(wrong).length) throw invalid("Some fields need your attention.", wrong);
}

const subjectOf = (rule: Pick<Rule, "id" | "name">) => ({ type: "rule", id: rule.id, label: rule.name });
const dataOf = ({ name, recordType, trigger, conditions, steps }: RuleInput) => ({
  ...{ name, recordType, trigger: json(trigger), conditions: json(conditions), steps: json(steps) },
});

async function ruleOf(db: Tx, id: string): Promise<Rule> {
  const rule = await db.rule.findFirst({ where: { id } });
  if (!rule) throw notFound("This rule");
  return rule;
}

export async function createRule(by: By, input: RuleInput): Promise<{ id: string }> {
  requireSettings(by, "workspace");
  return workspaceTx(by.workspaceId, async (db) => {
    await checkNames(db, input, null);
    const owned = { workspaceId: by.workspaceId, ownerId: by.actor.id, updatedBy: by.actor.name };
    const rule = await db.rule.create({ data: { ...dataOf(input), ...owned } });
    await recordChange(db, by.workspaceId, by.actor, "created", subjectOf(rule));
    return { id: rule.id };
  });
}

export async function saveRule(by: By, id: string, input: RuleInput): Promise<{ id: string }> {
  requireSettings(by, "workspace");
  return workspaceTx(by.workspaceId, async (db) => {
    const before = await ruleOf(db, id);
    if (before.enabled && !input.steps.length) throw conflict("no_steps", "Switch the rule off before you remove its last step.");
    await checkNames(db, input, id);
    const after = await db.rule.update({
      where: { id },
      data: { ...dataOf(input), version: { increment: 1 }, updatedBy: by.actor.name },
    });
    await recordChange(db, by.workspaceId, by.actor, "updated", subjectOf(after), diff(before, after, ["name", "version"]));
    return { id };
  });
}

export async function deleteRule(by: By, id: string): Promise<void> {
  requireSettings(by, "workspace");
  await workspaceTx(by.workspaceId, async (db) => {
    const rule = await ruleOf(db, id);
    await db.rule.delete({ where: { id } });
    await recordChange(db, by.workspaceId, by.actor, "deleted", subjectOf(rule));
  });
}

/** On: only what happens from now on counts. Off: whatever waits is stopped. */
export async function switchRule(by: By, id: string, enabled: boolean): Promise<void> {
  requireSettings(by, "workspace");
  await workspaceTx(by.workspaceId, async (db) => {
    const rule = await ruleOf(db, id);
    if (rule.enabled === enabled) return;
    const shape = shapeOf(rule);
    if (enabled && !shape.steps.length) throw conflict("no_steps", "Add a step first.");
    if (enabled) await checkNames(db, shape, id);
    const on = { enabledAt: new Date(), stoppedAt: null, stopText: null, ownerId: by.actor.id };
    await db.rule.update({ where: { id }, data: { enabled, ...(enabled && on) } });
    if (!enabled) await stopRuns(db, { ruleId: id }, "switched_off");
    const change = { enabled: { from: rule.enabled, to: enabled } };
    await recordChange(db, by.workspaceId, by.actor, "updated", subjectOf(rule), change);
  });
}

/** Adds a ready-made rule, still off, together with the templates it needs. */
export async function addStarter(by: By, key: StarterKey): Promise<{ id: string }> {
  requireSettings(by, "workspace");
  return workspaceTx(by.workspaceId, async (db) => {
    const there = await db.rule.findFirst({ where: { starter: key } });
    if (there) return { id: there.id };
    let shape = JSON.stringify(STARTERS[key]);
    for (const kind of Object.keys(STARTER_TEMPLATES) as (keyof typeof STARTER_TEMPLATES)[])
      for (const channel of STARTER_CHANNELS) {
        if (!shape.includes(placeholder(kind, channel))) continue;
        const { name, subject } = STARTER_TEMPLATES[kind];
        const template =
          (await db.messageTemplate.findFirst({ where: { name, channel, ownerId: null } })) ??
          (await db.messageTemplate.create({
            data: {
              ...{ workspaceId: by.workspaceId, channel, name, subject: channel === "EMAIL" ? subject : null },
              ...{ blocks: json(blocksOf(kind)), updatedByName: by.actor.name },
            },
          }));
        shape = shape.replaceAll(placeholder(kind, channel), template.id);
      }
    const input = { ...ruleShape.parse(JSON.parse(shape)), name: automation[`starter_${key}`] };
    const owned = { workspaceId: by.workspaceId, ownerId: by.actor.id, updatedBy: by.actor.name, starter: key };
    const rule = await db.rule.create({ data: { ...dataOf(input), ...owned } });
    await recordChange(db, by.workspaceId, by.actor, "created", subjectOf(rule));
    return { id: rule.id };
  });
}

export type RunView = {
  id: string;
  ruleId: string;
  ruleName: string;
  recordType: RuleType;
  recordLabel: string;
  href: string | null;
  state: RunState;
  /** Done, but with a step that was left out. */
  skipped: boolean;
  dueAt: string;
  createdAt: string;
  version: number;
  cause: Cause;
  results: StepResult[];
  shape: RuleShape;
  step: number;
};
const hrefOf = (type: string, id: string, dealId?: string) => {
  if (type === "event") return `/calendar?event=${id}`;
  if (type === "offer") return dealId ? `/deals/${dealId}` : null;
  const definition = definitionFor(type as "lead");
  return definition ? `/${definition.slug}/${id}` : null;
};
function runView(run: RuleRun & { rule: { name: string } }, dealId?: string): RunView {
  const { name: _name, ...stored } = run.definition as unknown as RuleShape & { name: string };
  const results = run.results as unknown as StepResult[];
  return {
    ...{ id: run.id, ruleId: run.ruleId, ruleName: run.rule.name, recordType: run.recordType as RuleType },
    ...{ recordLabel: run.recordLabel, href: hrefOf(run.recordType, run.recordId, dealId), state: run.status as RunState },
    skipped: results.some((entry) => entry.state === "skipped" && entry.do !== "end"),
    ...{ dueAt: run.dueAt.toISOString(), createdAt: run.createdAt.toISOString(), version: run.version },
    ...{ cause: run.cause as unknown as Cause, results, shape: ruleShape.parse(stored), step: run.step },
  };
}

const RUNS_PAGE = 50;
export async function listRuns(by: By, find: { ruleId?: string; before?: string }): Promise<{ runs: RunView[]; more: boolean }> {
  requireSettings(by, "workspace");
  const db = workspaceDb(by.workspaceId);
  const rows = await db.ruleRun.findMany({
    where: { ruleId: find.ruleId, ...(find.before && { createdAt: { lt: new Date(find.before) } }) },
    include: { rule: { select: { name: true } } },
    orderBy: [{ createdAt: "desc" }, { id: "desc" }],
    take: RUNS_PAGE + 1,
  });
  return { runs: rows.slice(0, RUNS_PAGE).map((row) => runView(row)), more: rows.length > RUNS_PAGE };
}

export async function readRun(by: By, id: string): Promise<RunView> {
  requireSettings(by, "workspace");
  const db = workspaceDb(by.workspaceId);
  const run = await db.ruleRun.findFirst({ where: { id }, include: { rule: { select: { name: true } } } });
  if (!run) throw notFound("This run");
  const offer =
    run.recordType === "offer" ? await db.offer.findFirst({ where: { id: run.recordId }, select: { dealId: true } }) : null;
  return runView(run, offer?.dealId);
}

/** Goes on from the step that failed. What was done before it is not done again. */
export async function retryRun(by: By, id: string): Promise<void> {
  requireSettings(by, "workspace");
  await workspaceTx(by.workspaceId, async (db) => {
    const run = await db.ruleRun.findFirst({ where: { id } });
    if (!run) throw notFound("This run");
    const results = (run.results as unknown as StepResult[]).filter((entry) => entry.state !== "failed");
    const { count } = await db.ruleRun.updateMany({
      where: { id, status: "FAILED" },
      data: { status: "WAITING", tries: 0, dueAt: new Date(), finishedAt: null, results: json(results) },
    });
    if (!count) throw conflict("not_failed", "This run has no failed step any more.");
  });
  wakeRules(by.workspaceId);
}

/** Records to try a rule on, newest first. */
export async function recordsToTry(by: By, type: RuleType): Promise<{ records: { id: string; name: string }[] }> {
  requireSettings(by, "workspace");
  const db = workspaceDb(by.workspaceId);
  const latest = { orderBy: { createdAt: "desc" }, take: 50 } as const;
  if (type === "offer") {
    const offers = await db.offer.findMany({ ...latest, include: { deal: { select: { name: true } } } });
    return { records: offers.map((offer) => ({ id: offer.id, name: `${offer.deal.name}, ${Number(offer.amount)}` })) };
  }
  const model = db[type as "lead"] as unknown as { findMany(args: object): Promise<{ id: string; name: string }[]> };
  const where = type === "lead" || type === "contact" ? { erasedAt: null } : {};
  return { records: await model.findMany({ ...latest, where, select: { id: true, name: true } }) };
}

export type Trial = { starts: boolean; conditions: boolean[]; results: StepResult[] };
/** Goes through a rule for a real record and changes nothing. The rule need not be saved. */
export async function tryRule(by: By, input: { rule: RuleInput; ruleId: string | null; recordId: string }): Promise<Trial> {
  requireSettings(by, "workspace");
  const { rule } = input;
  return workspaceTx(by.workspaceId, async (db) => {
    await checkNames(db, rule, input.ruleId);
    const record = await recordNow(db, rule.recordType, input.recordId);
    if (!record) throw notFound();
    const conditions = rule.conditions.map((entry) => holds(record, entry));
    const starts = conditions.every(Boolean);
    const results: StepResult[] = [];
    for (const [index, step] of starts ? rule.steps.entries() : []) {
      const about: About = {
        ...{ workspaceId: by.workspaceId, runId: "try", index, ruleId: input.ruleId ?? "new", ruleName: rule.name, chain: [] },
      };
      // Only the plan: `act` is never called here.
      const plans = await planStep(db, about, record, step);
      results.push(...plans.map((plan) => resultOf(plan, index, step.do, new Date())));
    }
    return { starts, conditions, results };
  });
}

export type { SendChannel };
