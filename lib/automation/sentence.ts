import {
  factOf,
  settable,
  type Condition,
  type RuleNames,
  type RuleShape,
  type RuleType,
  type Step,
  type StepResult,
} from "@/lib/automation/types";

/** Turns a rule into the sentence people read. Browser safe. */

type Say = (key: string, values?: Record<string, string | number>) => string;
/** The texts of the four areas a rule speaks of. */
export type Texts = { t: Say; records: Say; calendar: Say; deals: Say };
export type Part = { text: string; strong?: boolean };

const small = (text: string) => (/^.[a-z\s]/.test(text) ? text.charAt(0).toLowerCase() + text.slice(1) : text);

export function lengthOf({ t }: Texts, minutes: number): string {
  const count = Math.abs(minutes);
  if (count && count % 1440 === 0) return t("days", { count: count / 1440 });
  if (count && count % 60 === 0) return t("hours", { count: count / 60 });
  return t("minutes", { count });
}

export function factLabel({ t, records }: Texts, type: RuleType, field: string): string {
  if (field === "startsAt") return t("fact_startsAt");
  const fact = factOf(type, field);
  return fact ? (fact.label ? records(fact.label) : t(`fact_${field}`)) : field;
}

/** The word for a stored value of a field. */
export function valueLabel(texts: Texts, names: RuleNames, type: RuleType, field: string, value: string): string {
  if (field === "eventType") return texts.calendar(`type_${value}`);
  if (field === "eventStatus") return texts.t(`eventStatus_${value}`);
  if (field === "outcome") return texts.t(`outcome_${value}`);
  if (field === "offerStatus") return texts.deals(`status_${value}`);
  if (field === "stageId") return names.stages.find((stage) => stage.id === value)?.name ?? value;
  if (field === "agent") return names.people.find((person) => person.id === value)?.name ?? texts.t("say_missing");
  return factOf(type, field)?.worded ? texts.records(`${field}_${value}`) : value;
}

export function whoLabel({ t }: Texts, names: RuleNames, who: string): string {
  if (who === "agent") return t("say_itsAgent");
  if (who === "admins") return t("say_theAdmins");
  return names.people.find((person) => person.id === who)?.name ?? t("say_missing");
}

function whenOf(texts: Texts, names: RuleNames, { recordType: type, trigger }: RuleShape): string {
  const { t, calendar } = texts;
  const a = t(`a_${type}`);
  switch (trigger.on) {
    case "changed": {
      if (!trigger.field) return t("say_changed", { a });
      const field = small(factLabel(texts, type, trigger.field));
      return trigger.to
        ? t("say_changedTo", { a, field, value: valueLabel(texts, names, type, trigger.field, trigger.to) })
        : t("say_changedField", { a, field });
    }
    case "time": {
      const moment = t(`moment_${type}_${trigger.field}`);
      if (!trigger.minutes) return t("say_at", { moment });
      return t(trigger.minutes < 0 ? "say_before" : "say_after", { moment, time: lengthOf(texts, trigger.minutes) });
    }
    case "call":
      return trigger.result ? t("say_callResult", { a, value: calendar(`result_${trigger.result}`) }) : t("say_call", { a });
    default:
      return t(`say_${trigger.on}`, { a });
  }
}

export function conditionWords(texts: Texts, names: RuleNames, type: RuleType, { field, op, value }: Condition): string {
  const words = { field: small(factLabel(texts, type, field)), op: texts.t(`op_${op}`) };
  if (op === "empty" || op === "filled") return texts.t("say_alone", words);
  const shown = value === null || value === "" ? texts.t("say_missing") : valueLabel(texts, names, type, field, String(value));
  return texts.t("say_compare", { ...words, value: shown });
}

export function stepWords(texts: Texts, names: RuleNames, type: RuleType, step: Step): string {
  const { t } = texts;
  const or = (text: string | undefined) => text || t("say_missing");
  switch (step.do) {
    case "wait":
      return t("say_wait", { time: lengthOf(texts, step.minutes) });
    case "task": {
      const task = t(step.call ? "say_taskCall" : "say_task", { name: or(step.name), who: whoLabel(texts, names, step.who) });
      return step.minutes ? t("say_taskDue", { task, time: lengthOf(texts, step.minutes) }) : task;
    }
    case "assign":
      return t("say_assign", { who: whoLabel(texts, names, step.who) });
    case "field": {
      const known = settable(type).some((field) => field.name === step.field);
      const field = known ? small(factLabel(texts, type, step.field)) : t("say_missing");
      return step.value
        ? t("say_field", { field, value: valueLabel(texts, names, type, step.field, step.value) })
        : t("say_fieldEmpty", { field });
    }
    case "tag":
      return t(step.remove ? "say_tagRemove" : "say_tagAdd", { tag: or(step.tag) });
    case "notify":
      return t("say_notify", { who: whoLabel(texts, names, step.who), text: or(step.text) });
    case "send": {
      const chosen = Object.values(step.channel === "contact" ? step.templates : { one: step.templates[step.channel] });
      const called = [...new Set(names.templates.filter((entry) => chosen.includes(entry.id)).map((entry) => entry.name))];
      return t("say_send", { name: or(called.join(" / ")), channel: t(`by_${step.channel}`) });
    }
    case "rule":
      return t(step.act === "start" ? "say_ruleStart" : "say_ruleStop", {
        name: or(names.rules.find((entry) => entry.id === step.ruleId)?.name),
      });
    case "webhook":
      return t("say_webhook", { name: or(names.endpoints.find((entry) => entry.id === step.endpointId)?.name) });
  }
}

/** "When a lead is added, if status is New, wait 1 hour, then tell its agent …", with the chosen parts marked. */
export function sentenceOf(texts: Texts, names: RuleNames, rule: RuleShape): Part[] {
  const { t } = texts;
  const parts: Part[] = [{ text: whenOf(texts, names, rule), strong: true }];
  rule.conditions.forEach((entry, i) => {
    parts.push({ text: i ? ` ${t("say_and")} ` : `, ${t("say_if")} ` });
    parts.push({ text: conditionWords(texts, names, rule.recordType, entry), strong: true });
  });
  if (!rule.steps.length) parts.push({ text: `, ${t("say_nothing")}` });
  rule.steps.forEach((entry, i) => {
    parts.push({ text: i ? `, ${t("say_then")} ` : ", " });
    parts.push({ text: stepWords(texts, names, rule.recordType, entry), strong: true });
  });
  return [...parts, { text: "." }];
}

/** What a step did, or in a trial would do. */
export function resultWords(texts: Texts, names: RuleNames, type: RuleType, result: StepResult, trial = false): string {
  const { t } = texts;
  const { code, values } = result;
  const words: Record<string, string> = { ...values };
  if (values.minutes) words.time = lengthOf(texts, Number(values.minutes));
  if (values.channel) words.channel = t(`by_${values.channel}`);
  if (code === "field_set" || code === "already_set") {
    words.field = small(factLabel(texts, type, values.name));
    words.value = valueLabel(texts, names, type, values.name, values.value);
  }
  const key = code === "field_set" && !values.value ? "field_cleared" : code;
  return t(`${trial && result.state === "done" ? "would" : "code"}_${key}`, words);
}
