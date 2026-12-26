"use client";

import { useSyncExternalStore } from "react";
import { dayLabel, priorityLabel, type SupportT } from "@/components/invizo/support/support-settings-text";
import { zoneOptions } from "@/lib/calendar/zones";
import { useLocale, useT } from "@/lib/i18n/client";
import type { TranslationSettings } from "@/lib/support/effective-settings";
import { languageName, languageOptions } from "@/lib/support/languages";
import {
  DAYS,
  fromTime,
  MAX_TARGET_HOURS,
  PRIORITIES,
  toTime,
  type FieldErrors,
  type HoursForm,
  type TargetsForm,
} from "@/lib/support/settings-form";
import type { TranslationAvailability } from "@/lib/support/translate";

const noSubscription = () => () => {};

/** Server and browser can list different zones, so the full list is only rendered in the browser. */
function TimezoneSelect({ value, onChange }: { value: string; onChange: (zone: string) => void }) {
  const inBrowser = useSyncExternalStore(
    noSubscription,
    () => true,
    () => false,
  );
  const zones = inBrowser ? zoneOptions(Intl.supportedValuesOf("timeZone")) : [];
  return (
    <select className="shell-select support-medium" value={value} onChange={(e) => onChange(e.target.value)}>
      {(zones.includes(value) ? zones : [value, ...zones]).map((zone) => (
        <option key={zone} value={zone}>
          {zone}
        </option>
      ))}
    </select>
  );
}

export function HoursFields({
  value,
  errors,
  onChange,
}: {
  value: HoursForm;
  errors: FieldErrors;
  onChange: (value: HoursForm) => void;
}) {
  const t = useT("supportAdmin");
  const setDay = (key: keyof HoursForm["days"], range: [number, number] | null) =>
    onChange({ ...value, days: { ...value.days, [key]: range } });
  return (
    <>
      <label className="support-field">
        {t("settingsTimezone")}
        <TimezoneSelect value={value.timezone} onChange={(timezone) => onChange({ ...value, timezone })} />
      </label>
      <div className="support-days">
        {DAYS.map(([key]) => {
          const range = value.days[key];
          const label = dayLabel(t, key);
          return (
            <div key={key} className="support-day" data-closed={range ? undefined : "true"}>
              <label className="support-check">
                <input
                  type="checkbox"
                  checked={range !== null}
                  onChange={(e) => setDay(key, e.target.checked ? [540, 1020] : null)}
                />
                {label}
              </label>
              {range ? (
                <span className="support-btn-row">
                  <input
                    type="time"
                    className="support-input"
                    aria-label={t("settingsDayOpens", { day: label })}
                    value={toTime(range[0])}
                    aria-invalid={Boolean(errors[key])}
                    onChange={(e) => e.target.value && setDay(key, [fromTime(e.target.value), range[1]])}
                  />
                  <span className="support-muted">{t("settingsTo")}</span>
                  <input
                    type="time"
                    className="support-input"
                    aria-label={t("settingsDayCloses", { day: label })}
                    value={toTime(range[1] === 1440 ? 1439 : range[1])}
                    aria-invalid={Boolean(errors[key])}
                    aria-describedby={errors[key] ? `day-${key}-error` : undefined}
                    onChange={(e) => e.target.value && setDay(key, [range[0], fromTime(e.target.value)])}
                  />
                </span>
              ) : (
                <span className="support-muted">{t("settingsClosed")}</span>
              )}
              {errors[key] ? (
                <span id={`day-${key}-error`} className="support-field-error">
                  {errors[key]}
                </span>
              ) : null}
            </div>
          );
        })}
      </div>
    </>
  );
}

/** `prefix` keeps the error ids apart when a page has both first-reply and time-to-solve fields. */
export function TargetFields({
  value,
  errors,
  onChange,
  max = MAX_TARGET_HOURS,
  prefix = "target",
  disabled = false,
}: {
  value: TargetsForm;
  errors: FieldErrors;
  onChange: (value: TargetsForm) => void;
  max?: number;
  prefix?: string;
  disabled?: boolean;
}) {
  const t = useT("supportAdmin");
  return (
    <>
      <div className="support-grid-4">
        {PRIORITIES.map(([key]) => (
          <label key={key} className="support-field">
            {t("settingsPriorityHours", { label: priorityLabel(t, key) })}
            <input
              type="number"
              className="support-input"
              min={0.02}
              max={max}
              step="any"
              inputMode="decimal"
              disabled={disabled}
              value={value[key]}
              aria-invalid={Boolean(errors[key])}
              aria-describedby={errors[key] ? `${prefix}-${key}-error` : undefined}
              onChange={(e) => onChange({ ...value, [key]: e.target.value })}
            />
          </label>
        ))}
      </div>
      {PRIORITIES.map(([key]) =>
        errors[key] ? (
          <span key={key} id={`${prefix}-${key}-error`} className="support-field-error">
            {errors[key]}
          </span>
        ) : null,
      )}
    </>
  );
}

const BLOCKED = { no_provider: "settingsBlockedNoProvider", no_consent: "settingsBlockedNoConsent" } as const satisfies Record<
  Exclude<TranslationAvailability, "ready">,
  string
>;

/** The chip of a translation card: on, switched on but not able to run, or off. */
export function translationState(t: SupportT, value: TranslationSettings, availability: TranslationAvailability) {
  const running = value.enabled && availability === "ready";
  return {
    tone: running ? ("ok" as const) : ("off" as const),
    label: running ? t("settingsOn") : value.enabled ? t("settingsPaused") : t("settingsOff"),
  };
}

export function TranslationFields({
  value,
  availability,
  onChange,
}: {
  value: TranslationSettings;
  availability: TranslationAvailability;
  onChange: (value: TranslationSettings) => void;
}) {
  const t = useT("supportAdmin");
  const locale = useLocale();
  const teamLanguages = languageOptions([value.teamLanguage])
    .map((option) => ({ code: option.code, name: languageName(option.code, locale) }))
    .sort((a, b) => a.name.localeCompare(b.name, locale));
  const blocked = availability === "ready" ? null : t(BLOCKED[availability]);
  return (
    <>
      <label className="support-check">
        <input
          type="checkbox"
          checked={value.enabled}
          disabled={!value.enabled && Boolean(blocked)}
          aria-describedby={blocked ? "translation-blocked" : undefined}
          onChange={(e) => onChange({ ...value, enabled: e.target.checked })}
        />
        {t("settingsTranslateEnable")}
      </label>
      {blocked ? (
        <p id="translation-blocked" className="support-muted">
          {value.enabled ? `${t("settingsPausedPrefix")} ` : ""}
          {blocked}
        </p>
      ) : null}
      <label className="support-field">
        {t("settingsTeamLanguage")}
        <select
          className="shell-select support-medium"
          value={value.teamLanguage}
          disabled={!value.enabled}
          onChange={(e) => onChange({ ...value, teamLanguage: e.target.value })}
        >
          {teamLanguages.map((option) => (
            <option key={option.code} value={option.code}>
              {option.name}
            </option>
          ))}
        </select>
      </label>
      <label className="support-check">
        <input
          type="checkbox"
          checked={value.review}
          disabled={!value.enabled}
          onChange={(e) => onChange({ ...value, review: e.target.checked })}
        />
        {t("settingsTranslateReview")}
      </label>
      <label className="support-check">
        <input
          type="checkbox"
          checked={value.mark}
          disabled={!value.enabled}
          onChange={(e) => onChange({ ...value, mark: e.target.checked })}
        />
        {t("settingsTranslateMark", { language: languageName(value.teamLanguage, locale) })}
      </label>
    </>
  );
}

/** A website follows the workspace's value until someone picks "Custom". */
export function InheritChoice({
  name,
  label,
  custom,
  summary,
  onChange,
}: {
  name: string;
  label: string;
  custom: boolean;
  summary: string;
  onChange: (custom: boolean) => void;
}) {
  const t = useT("supportAdmin");
  return (
    <div className="support-choices support-radios" role="radiogroup" aria-label={label}>
      <label className="support-choice">
        <input type="radio" className="sr-only" name={name} checked={!custom} onChange={() => onChange(false)} />
        <strong>{t("settingsUseDefault")}</strong>
        <span>{summary}</span>
      </label>
      <label className="support-choice">
        <input type="radio" className="sr-only" name={name} checked={custom} onChange={() => onChange(true)} />
        <strong>{t("settingsCustomForWebsite")}</strong>
        <span>{t("settingsCustomNote")}</span>
      </label>
    </div>
  );
}

/** Takes the reader to the first problem, which may be far down the page. */
export function focusFirstInvalid() {
  const field = document.querySelector<HTMLElement>('.support-page [aria-invalid="true"]');
  field?.scrollIntoView({ block: "center" });
  field?.focus({ preventScroll: true });
}
