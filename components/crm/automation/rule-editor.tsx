"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useState } from "react";
import { ArrowDown, ArrowUp, Trash2 } from "lucide-react";
import { RuleSwitch, Sentence } from "@/components/crm/automation/rule-list";
import { LengthField, StepFields, ValueField } from "@/components/crm/automation/rule-fields";
import { TryPanel } from "@/components/crm/automation/try-panel";
import { AUTOMATION, RUNS, useRuleTexts } from "@/components/crm/automation/words";
import { useFormat } from "@/components/invizo/layout/workspace-context";
import { Card } from "@/components/invizo/ui/card";
import { askFirst } from "@/components/invizo/ui/confirm";
import { SelectField, TextField } from "@/components/invizo/ui/field";
import { PageHeader } from "@/components/invizo/ui/page-header";
import { factLabel } from "@/lib/automation/sentence";
import type { AutomationView, RuleView } from "@/lib/automation/store";
import {
  ALONE,
  CALL_OUTCOMES,
  FACTS,
  factOf,
  mayNameValue,
  MOMENTS,
  MOST_CONDITIONS,
  MOST_STEPS,
  OPS,
  RULE_TYPES,
  stepsFor,
  triggersFor,
  watched,
  type Condition,
  type RuleInput,
  type RuleType,
  type Step,
  type StepKind,
  type Trigger,
  type TriggerKind,
} from "@/lib/automation/types";
import { request } from "@/lib/http/client";
import { useSave } from "@/lib/http/use-save";
import { useT } from "@/lib/i18n/client";

const BLANK_TASK: Step = { do: "task", name: "", minutes: 1440, who: "agent", call: false };
const BLANK: Record<StepKind, Step> = {
  task: BLANK_TASK,
  assign: { do: "assign", who: "" },
  field: { do: "field", field: "", value: "" },
  tag: { do: "tag", tag: "", remove: false },
  notify: { do: "notify", who: "agent", text: "" },
  send: { do: "send", channel: "contact", templates: {} },
  rule: { do: "rule", act: "start", ruleId: "" },
  webhook: { do: "webhook", endpointId: "" },
  wait: { do: "wait", minutes: 60 },
};
const startOf = (on: TriggerKind, type: RuleType): Trigger => {
  if (on === "changed") return { on, field: null, to: null };
  if (on === "time") return { on, field: MOMENTS[type][0]!, minutes: 0 };
  return on === "call" ? { on, result: null } : { on };
};
const conditionOn = (type: RuleType, field: string): Condition => {
  const fact = factOf(type, field)!;
  const op = OPS[fact.kind][0];
  return { field, op, value: ALONE.includes(op) ? null : (fact.options?.[0] ?? "") };
};
const at = <T,>(list: T[], place: number, value: T) => list.map((entry, i) => (i === place ? value : entry));

export function RuleEditor({ rule, view }: { rule: RuleView | null; view: AutomationView }) {
  const t = useT("automation");
  const c = useT("common");
  const texts = useRuleTexts();
  const format = useFormat();
  const router = useRouter();
  const start: RuleInput = rule
    ? { name: rule.name, recordType: rule.recordType, trigger: rule.trigger, conditions: rule.conditions, steps: rule.steps }
    : { name: "", recordType: "lead", trigger: { on: "created" }, conditions: [], steps: [] };
  const [draft, setDraft] = useState<RuleInput>(start);
  // A key per step keeps the fields and the focus with their step while it moves.
  const [keys, setKeys] = useState(() => start.steps.map((_, i) => i));
  // The names without the templates that only stand in for starters.
  const names = { ...view.names, templates: view.names.templates.filter((entry) => !entry.id.startsWith("starter:")) };
  const type = draft.recordType;
  const save = useSave(
    () =>
      request<{ id: string }>(rule ? `/api/automation/${rule.id}` : "/api/automation", {
        method: rule ? "PUT" : "POST",
        body: draft,
      }),
    {
      done: t("saved"),
      refresh: [AUTOMATION, RUNS],
      onDone: (saved) => {
        if (!rule) router.replace(`/settings/automation?rule=${saved.id}`);
      },
    },
  );
  const remove = useSave(() => request(`/api/automation/${rule?.id}`, { method: "DELETE" }), {
    done: t("deleted"),
    refresh: [AUTOMATION, RUNS],
    onDone: () => router.push("/settings/automation"),
  });
  const faults = (save.fields ?? {}) as Record<string, string | undefined>;
  const change = (part: Partial<RuleInput>) => {
    save.clear();
    setDraft((now) => ({ ...now, ...part }));
  };
  const setSteps = (steps: Step[]) => change({ steps });
  const move = (from: number, to: number) => {
    const swap = <T,>(list: T[]) => at(at(list, from, list[to]!), to, list[from]!);
    setSteps(swap(draft.steps));
    setKeys(swap(keys));
  };
  return (
    <>
      <PageHeader
        title={rule?.name ?? t("newName")}
        subtitle={
          <Link className="link" href="/settings/automation">
            {t("allRules")}
          </Link>
        }
        actions={rule ? <RuleSwitch rule={rule} names={view.names} /> : null}
      />
      {rule?.stopped ? (
        <p className="ui-notice" data-tone="danger">
          {t(`stopped_${rule.stopped}`, { count: format.number(view.limits[rule.stopped]) })}
        </p>
      ) : null}
      <div className="rule-editor">
        <form
          className="rule-form"
          onSubmit={(event) => {
            event.preventDefault();
            void save.run();
          }}
        >
          <Card>
            <div className="ui-card-body ui-form">
              <p className="rule-sentence" aria-live="polite">
                <Sentence shape={draft} names={names} />
              </p>
              <div className="ui-form-row">
                <TextField
                  label={t("name")}
                  value={draft.name}
                  maxLength={120}
                  error={faults.name}
                  onChange={(name) => change({ name })}
                />
                <SelectField
                  label={t("about")}
                  value={type}
                  options={RULE_TYPES.map((value) => ({ value, label: t(`type_${value}`) }))}
                  onChange={(value) => {
                    const recordType = value as RuleType;
                    const on = triggersFor(recordType).includes(draft.trigger.on) ? draft.trigger.on : "created";
                    change({
                      recordType,
                      trigger: startOf(on, recordType),
                      conditions: [],
                      steps: draft.steps.filter((step) => stepsFor(recordType).includes(step.do) && step.do !== "field"),
                    });
                    setKeys(
                      keys.filter((_, i) => stepsFor(recordType).includes(draft.steps[i]!.do) && draft.steps[i]!.do !== "field"),
                    );
                  }}
                />
              </div>
            </div>
          </Card>
          <Card>
            <fieldset className="ui-card-body ui-form">
              <legend>{t("when")}</legend>
              <TriggerFields
                type={type}
                value={draft.trigger}
                onChange={(trigger) => change({ trigger })}
                faults={faults}
                view={view}
              />
            </fieldset>
          </Card>
          <Card>
            <fieldset className="ui-card-body ui-form">
              <legend>{t("onlyIf")}</legend>
              {draft.conditions.length ? null : <p className="muted">{t("always")}</p>}
              {draft.conditions.map((entry, i) => {
                const kind = factOf(type, entry.field)?.kind ?? "known";
                const set = (next: Condition) => change({ conditions: at(draft.conditions, i, next) });
                return (
                  <div key={i} className="rule-row">
                    <div className="ui-form-row">
                      <SelectField
                        label={t("field")}
                        value={entry.field}
                        error={faults[`conditions.${i}.field`]}
                        options={FACTS[type].map(({ name }) => ({ value: name, label: factLabel(texts, type, name) }))}
                        onChange={(field) => set(conditionOn(type, field))}
                      />
                      <SelectField
                        label={t("comparison")}
                        value={entry.op}
                        error={faults[`conditions.${i}.op`]}
                        options={OPS[kind].map((op) => ({ value: op, label: t(`op_${op}`) }))}
                        onChange={(value) => {
                          const op = value as Condition["op"];
                          set({ ...entry, op, value: ALONE.includes(op) ? null : (entry.value ?? "") });
                        }}
                      />
                      {ALONE.includes(entry.op) ? null : (
                        <ValueField
                          type={type}
                          field={entry.field}
                          names={names}
                          label={t("value")}
                          value={String(entry.value ?? "")}
                          error={faults[`conditions.${i}.value`]}
                          onChange={(value) => set({ ...entry, value })}
                        />
                      )}
                    </div>
                    <button
                      type="button"
                      className="shell-icon-btn"
                      aria-label={t("removeCondition", { number: i + 1 })}
                      onClick={() => change({ conditions: draft.conditions.filter((_, place) => place !== i) })}
                    >
                      <Trash2 size={16} aria-hidden="true" />
                    </button>
                  </div>
                );
              })}
              {draft.conditions.length < MOST_CONDITIONS ? (
                <div>
                  <button
                    type="button"
                    className="shell-btn"
                    data-size="sm"
                    onClick={() => change({ conditions: [...draft.conditions, conditionOn(type, FACTS[type][0]!.name)] })}
                  >
                    {t("addCondition")}
                  </button>
                </div>
              ) : null}
            </fieldset>
          </Card>
          <Card>
            <fieldset className="ui-card-body ui-form">
              <legend>{t("then")}</legend>
              {draft.steps.length ? null : <p className="muted">{t("noSteps")}</p>}
              <ol className="rule-steps">
                {draft.steps.map((step, i) => (
                  <li key={keys[i]} className="rule-row">
                    <div className="ui-form">
                      <SelectField
                        label={t("stepKind", { number: i + 1 })}
                        value={step.do}
                        error={faults[`steps.${i}.do`]}
                        options={stepsFor(type).map((kind) => ({ value: kind, label: t(`do_${kind}`) }))}
                        onChange={(kind) => setSteps(at(draft.steps, i, BLANK[kind as StepKind]))}
                      />
                      <StepFields
                        type={type}
                        step={step}
                        names={names}
                        ruleId={rule?.id ?? null}
                        error={(field) => faults[`steps.${i}.${field}`]}
                        onChange={(next) => setSteps(at(draft.steps, i, next))}
                      />
                    </div>
                    <div className="rule-row-actions">
                      <button
                        type="button"
                        className="shell-icon-btn"
                        aria-label={t("moveStepUp", { number: i + 1 })}
                        disabled={i === 0}
                        onClick={() => move(i, i - 1)}
                      >
                        <ArrowUp size={16} aria-hidden="true" />
                      </button>
                      <button
                        type="button"
                        className="shell-icon-btn"
                        aria-label={t("moveStepDown", { number: i + 1 })}
                        disabled={i === draft.steps.length - 1}
                        onClick={() => move(i, i + 1)}
                      >
                        <ArrowDown size={16} aria-hidden="true" />
                      </button>
                      <button
                        type="button"
                        className="shell-icon-btn"
                        aria-label={t("removeStep", { number: i + 1 })}
                        onClick={() => {
                          setSteps(draft.steps.filter((_, place) => place !== i));
                          setKeys(keys.filter((_, place) => place !== i));
                        }}
                      >
                        <Trash2 size={16} aria-hidden="true" />
                      </button>
                    </div>
                  </li>
                ))}
              </ol>
              {draft.steps.some((step) => step.do === "send") ? <p className="muted">{t("sendNote")}</p> : null}
              {faults.steps ? <p className="ui-error">{faults.steps}</p> : null}
              {draft.steps.length < MOST_STEPS ? (
                <div className="rule-add">
                  <button
                    type="button"
                    className="shell-btn"
                    data-size="sm"
                    onClick={() => {
                      setSteps([...draft.steps, BLANK_TASK]);
                      setKeys([...keys, Math.max(-1, ...keys) + 1]);
                    }}
                  >
                    {t("addStep")}
                  </button>
                  <span className="muted">
                    {t("stepCount", { count: format.number(draft.steps.length), most: format.number(MOST_STEPS) })}
                  </span>
                </div>
              ) : (
                <p className="muted">{t("stepsFull")}</p>
              )}
            </fieldset>
          </Card>
          {rule?.enabled ? <p className="ui-notice">{t("editOn")}</p> : null}
          {save.error && !Object.keys(faults).length ? (
            <p className="ui-error" role="alert">
              {save.error.message}
            </p>
          ) : null}
          <div className="ui-actions">
            <button className="shell-btn" data-variant="primary" disabled={save.busy}>
              {t("save")}
            </button>
            {rule ? (
              <>
                <Link className="shell-btn" href={`/settings/automation?tab=runs&rule=${rule.id}`}>
                  {t("showRuns")}
                </Link>
                <button
                  type="button"
                  className="shell-btn"
                  data-variant="danger"
                  disabled={remove.busy}
                  onClick={async () => {
                    if (await askFirst(t("deleteQuestion", { name: rule.name }), c("delete"))) void remove.run();
                  }}
                >
                  {c("delete")}
                </button>
              </>
            ) : null}
          </div>
          {rule ? (
            <p className="muted">
              {t("version", {
                version: rule.version,
                name: rule.updatedBy ?? "",
                date: format.dateTime(rule.updatedAt),
              })}
            </p>
          ) : null}
        </form>
        <TryPanel key={type} draft={draft} ruleId={rule?.id ?? null} names={names} />
      </div>
    </>
  );
}

function TriggerFields({
  type,
  value,
  onChange,
  faults,
  view,
}: {
  type: RuleType;
  value: Trigger;
  onChange: (value: Trigger) => void;
  faults: Record<string, string | undefined>;
  view: AutomationView;
}) {
  const t = useT("automation");
  const calendar = useT("calendar");
  const texts = useRuleTexts();
  const [side, setSide] = useState(value.on === "time" && value.minutes < 0 ? "before" : "after");
  const timed = value.on === "time" ? (value.minutes === 0 && side !== "atMoment" ? "atMoment" : side) : side;
  return (
    <div className="ui-form-row">
      <SelectField
        label={t("whenKind")}
        value={value.on}
        error={faults.trigger}
        options={triggersFor(type).map((on) => ({ value: on, label: t(`on_${on}`) }))}
        onChange={(on) => onChange(startOf(on as TriggerKind, type))}
      />
      {value.on === "changed" ? (
        <SelectField
          label={t("field")}
          value={value.field ?? ""}
          error={faults["trigger.field"]}
          options={[
            { value: "", label: t("anyField") },
            ...watched(type).map((field) => ({ value: field, label: factLabel(texts, type, field) })),
          ]}
          onChange={(field) => onChange({ on: "changed", field: field || null, to: null })}
        />
      ) : null}
      {value.on === "changed" && value.field && mayNameValue(type, value.field) ? (
        <ValueField
          type={type}
          field={value.field}
          names={view.names}
          label={t("toValue")}
          any={t("anyValue")}
          value={value.to ?? ""}
          error={faults["trigger.to"]}
          onChange={(to) => onChange({ ...value, to: to || null })}
        />
      ) : null}
      {value.on === "time" ? (
        <>
          <SelectField
            label={t("side")}
            value={timed}
            options={(["before", "after", "atMoment"] as const).map((entry) => ({ value: entry, label: t(entry) }))}
            onChange={(next) => {
              setSide(next);
              const length = Math.abs(value.minutes) || 60;
              onChange({ ...value, minutes: next === "atMoment" ? 0 : next === "before" ? -length : length });
            }}
          />
          {timed === "atMoment" ? null : (
            <LengthField
              key={timed}
              label={t("length")}
              minutes={Math.abs(value.minutes)}
              error={faults["trigger.minutes"]}
              onChange={(minutes) => onChange({ ...value, minutes: timed === "before" ? -minutes : minutes })}
            />
          )}
          <SelectField
            label={t("moment")}
            value={value.field}
            error={faults["trigger.field"]}
            options={MOMENTS[type].map((field) => ({ value: field, label: texts.t(`moment_${type}_${field}`) }))}
            onChange={(field) => onChange({ ...value, field })}
          />
        </>
      ) : null}
      {value.on === "call" ? (
        <SelectField
          label={t("callResult")}
          value={value.result ?? ""}
          options={[
            { value: "", label: t("anyResult") },
            ...CALL_OUTCOMES.map((result) => ({ value: result, label: calendar(`result_${result}`) })),
          ]}
          onChange={(result) => onChange({ on: "call", result: (result || null) as (typeof CALL_OUTCOMES)[number] | null })}
        />
      ) : null}
    </div>
  );
}
