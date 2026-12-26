import { z } from "zod";
import { EVENT_TYPES } from "@/lib/calendar/words";
import { OFFER_STATUSES } from "@/lib/deals/words";
import { definitionFor, type FieldDef } from "@/lib/records/definitions";

/** What a rule can be made of. Browser safe: the editor, the check on saving and the worker share it. */

export const RULE_TYPES = ["lead", "contact", "request", "property", "deal", "event", "offer"] as const;
export type RuleType = (typeof RULE_TYPES)[number];
export const MOST_STEPS = 10;
export const MOST_CONDITIONS = 10;

export const OPS = {
  choice: ["is", "isNot"],
  list: ["has", "hasNot"],
  words: ["is", "isNot", "empty", "filled"],
  number: ["over", "under", "empty", "filled"],
  person: ["is", "isNot", "empty", "filled"],
  known: ["empty", "filled"],
} as const;
export type FactKind = keyof typeof OPS;
export type Op = (typeof OPS)[FactKind][number];
/** Operations that need nothing to compare with. */
export const ALONE: readonly string[] = ["empty", "filled"];

/** Something about a record a condition can ask for. Labels are `field_<label>` in the records texts, or ours. */
export type RuleFact = {
  name: string;
  kind: FactKind;
  /** A label key of the records texts, or null when `fact_<name>` of the automation texts is used. */
  label: string | null;
  options?: readonly string[];
  /** The options have texts `<name>_<option>` in the records texts. */
  worded?: boolean;
};

const KIND_OF: Partial<Record<FieldDef["kind"], FactKind>> = {
  ...{ select: "choice", multi: "list", words: "list", text: "words", money: "number", number: "number" },
  ...{ phone: "known", email: "known", phones: "known", emails: "known", day: "known", stage: "choice" },
};
const fromRecord = (type: RuleType): RuleFact[] =>
  (definitionFor(type)?.fields ?? []).flatMap((field) => {
    const kind = KIND_OF[field.kind];
    if (!kind || field.name === "name") return [];
    return [{ name: field.name, kind, label: field.label, options: field.options, worded: Boolean(field.options) }];
  });
const own = (name: string, kind: FactKind, options?: readonly string[]): RuleFact => ({ name, kind, label: null, options });

const AGENT = own("agent", "person");
const NEXT_STEP = own("nextStep", "known");
export const FACTS: Record<RuleType, RuleFact[]> = {
  lead: [...fromRecord("lead"), AGENT, NEXT_STEP],
  contact: [...fromRecord("contact"), AGENT, NEXT_STEP],
  request: [...fromRecord("request"), AGENT],
  property: [...fromRecord("property"), AGENT],
  deal: [...fromRecord("deal"), own("outcome", "choice", ["OPEN", "WON", "LOST"]), AGENT, NEXT_STEP],
  event: [
    own("eventType", "choice", EVENT_TYPES),
    own("eventStatus", "choice", ["PLANNED", "DONE", "CANCELLED"]),
    own("interest", "number"),
    own("feedback", "known"),
    AGENT,
  ],
  offer: [own("offerStatus", "choice", OFFER_STATUSES), own("amount", "number"), AGENT],
};
export const factOf = (type: RuleType, name: string): RuleFact | undefined => FACTS[type].find((fact) => fact.name === name);

/** Moments a rule can wait for. A day without a time counts as nine in the morning of the workspace. */
export const MOMENTS: Record<RuleType, readonly string[]> = {
  lead: ["createdAt"],
  contact: ["createdAt"],
  request: ["createdAt", "moveDate"],
  property: ["createdAt"],
  deal: ["createdAt", "stageSince", "closeOn"],
  event: ["startsAt", "endsAt"],
  offer: ["expiresAt", "createdAt"],
};
/** Fields whose change can start a rule. */
export const watched = (type: RuleType): string[] => [
  ...FACTS[type].filter((fact) => fact.name !== "nextStep" && fact.name !== "outcome").map((fact) => fact.name),
  ...(type === "event" ? ["startsAt"] : []),
];
/** Those where a rule can wait for one certain value. */
export const mayNameValue = (type: RuleType, field: string): boolean => factOf(type, field)?.kind === "choice";

export const CALL_OUTCOMES = ["answered", "no_answer", "voicemail", "busy", "wrong_number"] as const;
export const HAS_PERSON: readonly RuleType[] = ["lead", "contact"];
export const TRIGGERS = ["created", "changed", "time", "message", "call", "rule"] as const;
export type TriggerKind = (typeof TRIGGERS)[number];
export const triggersFor = (type: RuleType): TriggerKind[] =>
  TRIGGERS.filter((kind) => HAS_PERSON.includes(type) || (kind !== "message" && kind !== "call"));

/** Fields a rule may change. */
export const settable = (type: RuleType): FieldDef[] =>
  (definitionFor(type)?.fields ?? []).filter(
    (field) => !field.readOnly && ["select", "text", "money", "number"].includes(field.kind) && field.name !== "name",
  );
export const isRecord = (type: RuleType): boolean => Boolean(definitionFor(type));

export const STEPS = ["task", "assign", "field", "tag", "notify", "send", "rule", "webhook", "wait"] as const;
export type StepKind = (typeof STEPS)[number];
export const stepsFor = (type: RuleType): StepKind[] =>
  STEPS.filter((kind) => isRecord(type) || !["assign", "field", "tag"].includes(kind));

const MOST_MINUTES = 60 * 24 * 365;
const id = z.string().min(1, "Choose one.").max(60);
const minutes = z.number({ error: "Enter a number." }).int("Enter a whole number.").min(1, "Enter a number.").max(MOST_MINUTES);
export const SEND_CHANNELS = ["EMAIL", "SMS", "WHATSAPP"] as const;
export type SendChannel = (typeof SEND_CHANNELS)[number];

const trigger = z.discriminatedUnion("on", [
  z.object({ on: z.literal("created") }),
  z.object({ on: z.literal("changed"), field: z.string().max(40).nullable(), to: z.string().max(100).nullable() }),
  z.object({
    on: z.literal("time"),
    field: z.string().max(40),
    /** Below zero: before that moment. */
    minutes: z.number({ error: "Enter a number." }).int().min(-MOST_MINUTES).max(MOST_MINUTES),
  }),
  z.object({ on: z.literal("message") }),
  z.object({ on: z.literal("call"), result: z.enum(CALL_OUTCOMES).nullable() }),
  /** Only another rule starts it. */
  z.object({ on: z.literal("rule") }),
]);
const condition = z.object({
  field: z.string().max(40),
  op: z.enum(["is", "isNot", "has", "hasNot", "over", "under", "empty", "filled"]),
  value: z.union([z.string().trim().max(200), z.number()]).nullable(),
});
const step = z.discriminatedUnion("do", [
  z.object({ do: z.literal("wait"), minutes }),
  z.object({
    do: z.literal("task"),
    name: z.string().trim().min(1, "Write what has to be done.").max(200),
    /** Due this long after the step. */
    minutes: minutes.or(z.literal(0)),
    /** "agent" is the agent of the record, otherwise a person. */
    who: id,
    call: z.boolean().default(false),
  }),
  z.object({ do: z.literal("assign"), who: id }),
  z.object({ do: z.literal("field"), field: id, value: z.string().trim().max(200) }),
  z.object({ do: z.literal("tag"), tag: z.string().trim().min(1, "Enter a tag.").max(60), remove: z.boolean().default(false) }),
  z.object({
    do: z.literal("notify"),
    /** "agent", "admins" or a person. */
    who: id,
    text: z.string().trim().min(1, "Write what they should read.").max(200),
  }),
  z.object({
    do: z.literal("send"),
    channel: z.enum(["contact", ...SEND_CHANNELS]),
    templates: z.partialRecord(z.enum(SEND_CHANNELS), z.string().max(60)),
  }),
  z.object({ do: z.literal("rule"), act: z.enum(["start", "stop"]), ruleId: id }),
  z.object({ do: z.literal("webhook"), endpointId: id }),
]);
export type Trigger = z.infer<typeof trigger>;
export type Condition = z.infer<typeof condition>;
export type Step = z.infer<typeof step>;

export const ruleShape = z.object({
  recordType: z.enum(RULE_TYPES),
  trigger,
  conditions: z.array(condition).max(MOST_CONDITIONS),
  steps: z.array(step).max(MOST_STEPS, `A rule has at most ${MOST_STEPS} steps.`),
});
export type RuleShape = z.infer<typeof ruleShape>;

type Fault = { path: (string | number)[]; message: string };
/** What does not fit the kind of record, or is not finished. */
export function faultsOf(rule: RuleShape): Fault[] {
  const { recordType: type, trigger: start, conditions, steps } = rule;
  const faults: Fault[] = [];
  const say = (message: string, ...path: (string | number)[]) => void faults.push({ path, message });
  if (!triggersFor(type).includes(start.on)) say("Choose what starts the rule.", "trigger");
  if (start.on === "changed" && start.field && !watched(type).includes(start.field)) say("Choose a field.", "trigger", "field");
  if (start.on === "changed" && start.to && !(start.field && mayNameValue(type, start.field)))
    say("Choose a value.", "trigger", "to");
  if (start.on === "time" && !MOMENTS[type].includes(start.field)) say("Choose a moment.", "trigger", "field");
  conditions.forEach((entry, i) => {
    const fact = factOf(type, entry.field);
    if (!fact) return say("Choose a field.", "conditions", i, "field");
    if (!(OPS[fact.kind] as readonly string[]).includes(entry.op)) return say("Choose a comparison.", "conditions", i, "op");
    if (ALONE.includes(entry.op)) return;
    if (entry.value === null || entry.value === "") return say("Enter a value.", "conditions", i, "value");
    if (fact.kind === "number" && !Number.isFinite(Number(entry.value))) say("Enter a number.", "conditions", i, "value");
    if (fact.options && !fact.options.includes(String(entry.value))) say("Choose a value.", "conditions", i, "value");
  });
  steps.forEach((entry, i) => {
    if (!stepsFor(type).includes(entry.do)) return say("This step does not fit this kind of record.", "steps", i, "do");
    if (entry.do === "field") {
      const field = settable(type).find((one) => one.name === entry.field);
      if (!field) return say("Choose a field.", "steps", i, "field");
      if (field.options ? !field.options.includes(entry.value) : field.required && !entry.value)
        say("Choose a value.", "steps", i, "value");
    }
    if (entry.do === "send") {
      const chosen = SEND_CHANNELS.filter((channel) => entry.templates[channel]);
      if (entry.channel === "contact" ? !chosen.length : !entry.templates[entry.channel])
        say("Choose a template.", "steps", i, "templates");
    }
  });
  return faults;
}

export const ruleInput = ruleShape
  .extend({ name: z.string().trim().min(1, "Enter a name.").max(120) })
  .superRefine((rule, context) => {
    for (const { path, message } of faultsOf(rule)) context.addIssue({ code: "custom", path, message });
  });
export type RuleInput = z.infer<typeof ruleInput>;

/** Whether messages to clients can leave because of this rule. */
export const writesToClients = (rule: Pick<RuleShape, "steps">): boolean => rule.steps.some((entry) => entry.do === "send");

export type StepResult = {
  step: number;
  /** "end" tells why the run ended early. */
  do: StepKind | "end";
  state: "done" | "skipped" | "failed";
  /** Text key, together with its values. */
  code: string;
  values: Record<string, string>;
  at: string;
  /** The field or tag the step changed, so the rule does not end because of its own work. */
  field?: string;
};
export const RUN_STATES = ["WAITING", "DONE", "FAILED", "STOPPED"] as const;
export type RunState = (typeof RUN_STATES)[number];
export type Cause = { on: TriggerKind; at: string; field?: string; from?: string; to?: string; by?: string };
/** The people, templates and other names the editor chooses from and the sentence speaks of. */
export type RuleNames = {
  people: { id: string; name: string }[];
  stages: { id: string; name: string }[];
  templates: { id: string; name: string; channel: SendChannel }[];
  rules: { id: string; name: string; recordType: string; called: boolean }[];
  endpoints: { id: string; name: string }[];
};
