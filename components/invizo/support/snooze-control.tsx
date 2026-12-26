"use client";

import { useState, type RefObject } from "react";
import { SNOOZE_MAX_DAYS, snoozePreset, type SnoozePreset } from "@/lib/support/views";
import { useT } from "@/lib/i18n/client";
import { snoozeProblem } from "@/components/invizo/support/inbox-text";

export const SNOOZE_OPTIONS = [
  { id: "later", labelKey: "snoozeLater" },
  { id: "tomorrow", labelKey: "snoozeTomorrow" },
  { id: "monday", labelKey: "snoozeMonday" },
] as const satisfies readonly { id: SnoozePreset; labelKey: string }[];

/** What a datetime-local field reads and writes: the member's own clock, to the minute. */
const localValue = (date: Date) => new Date(date.getTime() - date.getTimezoneOffset() * 60_000).toISOString().slice(0, 16);

/** The snooze picker in a conversation's header. */
export function SnoozeSelect({
  snoozed,
  disabled,
  onPick,
  onCustom,
  selectRef,
}: {
  snoozed: boolean;
  disabled: boolean;
  onPick: (until: Date) => void;
  onCustom: () => void;
  /** Where focus goes back to when the custom-time row closes. */ selectRef?: RefObject<HTMLSelectElement | null>;
}) {
  const t = useT("support");
  return (
    <select
      ref={selectRef}
      aria-label={t("snoozeButton")}
      className="shell-select"
      value=""
      disabled={disabled}
      onChange={(e) => {
        const value = e.target.value;
        if (value === "custom") onCustom();
        else if (value) onPick(snoozePreset(value as SnoozePreset));
      }}
    >
      <option value="">{snoozed ? t("snoozeChange") : t("snoozeButton")}</option>
      {SNOOZE_OPTIONS.map((option) => (
        <option key={option.id} value={option.id}>
          {t(option.labelKey)}
        </option>
      ))}
      <option value="custom">{t("snoozeCustom")}</option>
    </select>
  );
}

/** The row under the header for a time of the agent's own choosing. */
export function SnoozeCustom({
  busy,
  onSnooze,
  onCancel,
}: {
  busy: boolean;
  onSnooze: (until: Date) => void;
  onCancel: () => void;
}) {
  const t = useT("support");
  const c = useT("common");
  // Rendered only after a click, so the browser's clock is the only one involved.
  const [now] = useState(() => new Date());
  const [value, setValue] = useState(() => localValue(snoozePreset("tomorrow", now)));
  const [problem, setProblem] = useState<string | null>(null);
  return (
    <form
      className="support-translate-bar"
      onSubmit={(e) => {
        e.preventDefault();
        const until = new Date(value);
        const error = snoozeProblem(t, until);
        setProblem(error);
        if (!error) onSnooze(until);
      }}
    >
      <label htmlFor="snooze-until">
        {t("snoozeBackAt")}
        <input
          id="snooze-until"
          type="datetime-local"
          className="support-input"
          required
          autoFocus
          value={value}
          min={localValue(now)}
          max={localValue(new Date(now.getTime() + SNOOZE_MAX_DAYS * 86_400_000))}
          aria-invalid={problem ? true : undefined}
          aria-describedby={problem ? "snooze-problem" : undefined}
          onChange={(e) => {
            setValue(e.target.value);
            setProblem(null);
          }}
        />
      </label>
      <button type="submit" className="shell-btn" data-variant="primary" disabled={busy}>
        {t("snoozeButton")}
      </button>
      <button type="button" className="shell-btn" onClick={onCancel}>
        {c("cancel")}
      </button>
      {problem ? (
        <span id="snooze-problem" role="alert" className="support-error">
          {problem}
        </span>
      ) : null}
    </form>
  );
}
