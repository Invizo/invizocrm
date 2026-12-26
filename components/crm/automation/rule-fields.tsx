"use client";

import Link from "next/link";
import { useId, useState } from "react";
import { useRuleTexts } from "@/components/crm/automation/words";
import { SelectField, TextField } from "@/components/invizo/ui/field";
import { Check } from "@/components/settings/check";
import { factLabel, valueLabel } from "@/lib/automation/sentence";
import {
  factOf,
  SEND_CHANNELS,
  settable,
  type RuleNames,
  type RuleType,
  type SendChannel,
  type Step,
} from "@/lib/automation/types";
import { useT } from "@/lib/i18n/client";

type Choice = { value: string; label: string };
const named = (list: { id: string; name: string }[]): Choice[] => list.map(({ id, name }) => ({ value: id, label: name }));

/** A value of a field: a list when the field has one, otherwise an entry. */
export function ValueField({
  type,
  field,
  names,
  label,
  value,
  onChange,
  any,
  hint,
  error,
}: {
  type: RuleType;
  field: string;
  names: RuleNames;
  label: string;
  value: string;
  onChange: (value: string) => void;
  /** The word for no certain value, when that may be chosen. */
  any?: string;
  hint?: string;
  error?: string;
}) {
  const t = useT("automation");
  const texts = useRuleTexts();
  const fact = factOf(type, field);
  const choices =
    field === "stageId"
      ? named(names.stages)
      : fact?.kind === "person"
        ? named(names.people)
        : fact?.options?.map((option) => ({ value: option, label: valueLabel(texts, names, type, field, option) }));
  if (!choices)
    return (
      <TextField
        label={label}
        value={value}
        hint={hint}
        error={error}
        maxLength={200}
        inputMode={fact?.kind === "number" ? "decimal" : undefined}
        onChange={onChange}
      />
    );
  const known = choices.some((choice) => choice.value === value);
  return (
    <SelectField
      label={label}
      value={known ? value : ""}
      error={error}
      options={[...(any || !known ? [{ value: "", label: any ?? t("choose") }] : []), ...choices]}
      onChange={onChange}
    />
  );
}

/** Minutes as a number with its unit, kept as people entered it. */
export function LengthField({
  label,
  minutes,
  onChange,
  error,
}: {
  label: string;
  minutes: number;
  onChange: (minutes: number) => void;
  error?: string;
}) {
  const t = useT("automation");
  const id = useId();
  const [unit, setUnit] = useState(minutes && minutes % 1440 === 0 ? 1440 : minutes && minutes % 60 === 0 ? 60 : 1);
  const [text, setText] = useState(String(minutes / unit));
  const set = (nextText: string, nextUnit: number) => {
    setText(nextText);
    setUnit(nextUnit);
    onChange(Math.round(Number(nextText) * nextUnit) || 0);
  };
  return (
    <div className="ui-field">
      <label className="ui-label" htmlFor={id}>
        {label}
      </label>
      <div className="rule-length">
        <input
          id={id}
          className="ui-input"
          type="number"
          min={0}
          step={1}
          inputMode="numeric"
          value={text}
          aria-invalid={error ? true : undefined}
          aria-describedby={error ? `${id}-error` : undefined}
          onChange={(event) => set(event.target.value, unit)}
        />
        <select
          className="ui-input"
          aria-label={t("unit")}
          value={unit}
          onChange={(event) => set(text, Number(event.target.value))}
        >
          <option value={1}>{t("unit_minutes")}</option>
          <option value={60}>{t("unit_hours")}</option>
          <option value={1440}>{t("unit_days")}</option>
        </select>
      </div>
      {error ? (
        <p className="ui-error" id={`${id}-error`}>
          {error}
        </p>
      ) : null}
    </div>
  );
}

/** What belongs to one kind of step. */
export function StepFields({
  type,
  step,
  names,
  ruleId,
  error,
  onChange,
}: {
  type: RuleType;
  step: Step;
  names: RuleNames;
  ruleId: string | null;
  error: (field: string) => string | undefined;
  onChange: (step: Step) => void;
}) {
  const t = useT("automation");
  const texts = useRuleTexts();
  const choose = { value: "", label: t("choose") };
  const agent = { value: "agent", label: t("itsAgent") };
  const people = named(names.people);
  switch (step.do) {
    case "wait":
      return (
        <LengthField
          label={t("length")}
          minutes={step.minutes}
          error={error("minutes")}
          onChange={(minutes) => onChange({ ...step, minutes })}
        />
      );
    case "task":
      return (
        <>
          <TextField
            label={t("what")}
            value={step.name}
            maxLength={200}
            error={error("name")}
            onChange={(name) => onChange({ ...step, name })}
          />
          <div className="ui-form-row">
            <SelectField
              label={t("who")}
              value={step.who}
              error={error("who")}
              options={[agent, ...people]}
              onChange={(who) => onChange({ ...step, who })}
            />
            <LengthField
              label={t("dueIn")}
              minutes={step.minutes}
              error={error("minutes")}
              onChange={(minutes) => onChange({ ...step, minutes })}
            />
          </div>
          <Check label={t("asCall")} checked={step.call} onChange={(call) => onChange({ ...step, call })} />
        </>
      );
    case "assign":
      return (
        <SelectField
          label={t("who")}
          value={step.who}
          error={error("who")}
          options={[choose, ...people]}
          onChange={(who) => onChange({ ...step, who })}
        />
      );
    case "field": {
      const field = settable(type).find((entry) => entry.name === step.field);
      return (
        <div className="ui-form-row">
          <SelectField
            label={t("field")}
            value={step.field}
            error={error("field")}
            options={[choose, ...settable(type).map(({ name }) => ({ value: name, label: factLabel(texts, type, name) }))]}
            onChange={(name) => onChange({ ...step, field: name, value: "" })}
          />
          {field ? (
            <ValueField
              type={type}
              field={step.field}
              names={names}
              label={t("setTo")}
              hint={field.required ? undefined : t("emptyIt")}
              value={step.value}
              error={error("value")}
              onChange={(value) => onChange({ ...step, value })}
            />
          ) : null}
        </div>
      );
    }
    case "tag":
      return (
        <div className="ui-form-row">
          <SelectField
            label={t("tagHow")}
            value={step.remove ? "remove" : "add"}
            options={[
              { value: "add", label: t("tagAdd") },
              { value: "remove", label: t("tagRemove") },
            ]}
            onChange={(how) => onChange({ ...step, remove: how === "remove" })}
          />
          <TextField
            label={t("tag")}
            value={step.tag}
            maxLength={60}
            error={error("tag")}
            onChange={(tag) => onChange({ ...step, tag })}
          />
        </div>
      );
    case "notify":
      return (
        <>
          <SelectField
            label={t("who")}
            value={step.who}
            error={error("who")}
            options={[agent, { value: "admins", label: t("theAdmins") }, ...people]}
            onChange={(who) => onChange({ ...step, who })}
          />
          <TextField
            label={t("note")}
            value={step.text}
            maxLength={200}
            error={error("text")}
            onChange={(text) => onChange({ ...step, text })}
          />
        </>
      );
    case "send": {
      const channels: readonly SendChannel[] = step.channel === "contact" ? SEND_CHANNELS : [step.channel];
      return (
        <>
          <SelectField
            label={t("channel")}
            value={step.channel}
            hint={step.channel === "contact" ? t("contactHint") : undefined}
            options={(["contact", ...SEND_CHANNELS] as const).map((channel) => ({
              value: channel,
              label: t(`channel_${channel}`),
            }))}
            onChange={(channel) => onChange({ ...step, channel: channel as typeof step.channel })}
          />
          <div className="ui-form-row">
            {channels.map((channel) => (
              <SelectField
                key={channel}
                label={t(`template_${channel}`)}
                value={step.templates[channel] ?? ""}
                error={error("templates")}
                options={[
                  { value: "", label: t(step.channel === "contact" ? "noTemplate" : "choose") },
                  ...named(names.templates.filter((entry) => entry.channel === channel)),
                ]}
                onChange={(id) => {
                  const templates = { ...step.templates, [channel]: id };
                  if (!id) delete templates[channel];
                  onChange({ ...step, templates });
                }}
              />
            ))}
          </div>
          <p className="ui-hint">
            {t("templatesHint")}{" "}
            <Link className="link" href="/settings/templates">
              {t("templatesLink")}
            </Link>
          </p>
        </>
      );
    }
    case "rule":
      return (
        <div className="ui-form-row">
          <SelectField
            label={t("ruleAct")}
            value={step.act}
            options={(["start", "stop"] as const).map((act) => ({ value: act, label: t(`act_${act}`) }))}
            onChange={(act) => onChange({ ...step, act: act as typeof step.act, ruleId: "" })}
          />
          <SelectField
            label={t("otherRule")}
            value={step.ruleId}
            error={error("ruleId")}
            options={[
              choose,
              ...named(
                names.rules.filter(
                  (entry) => entry.id !== ruleId && entry.recordType === type && (step.act === "stop" || entry.called),
                ),
              ),
            ]}
            onChange={(id) => onChange({ ...step, ruleId: id })}
          />
        </div>
      );
    case "webhook":
      return (
        <SelectField
          label={t("endpoint")}
          value={step.endpointId}
          error={error("endpointId")}
          hint={names.endpoints.length ? undefined : t("noEndpoints")}
          options={[choose, ...named(names.endpoints)]}
          onChange={(endpointId) => onChange({ ...step, endpointId })}
        />
      );
  }
}
