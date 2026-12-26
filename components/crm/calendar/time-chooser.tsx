"use client";

import { useState } from "react";
import { SelectField } from "@/components/invizo/ui/field";
import { localTime } from "@/lib/calendar/time";
import { useLocale, useT } from "@/lib/i18n/client";
import { formatDate } from "@/lib/i18n/format";

/** A day, then one of its free times. For people outside the agency who choose their own appointment. */
export function TimeChooser({
  times,
  timeZone,
  chosen,
  onChoose,
}: {
  times: string[];
  timeZone: string;
  chosen: string;
  onChoose: (at: string) => void;
}) {
  const t = useT("calendar");
  const locale = useLocale();
  const [openDay, setOpenDay] = useState("");
  const dayOf = (at: string) => localTime(new Date(at), timeZone).day;
  const days = [...new Set(times.map(dayOf))];
  const inDay = (day: string) => times.filter((at) => dayOf(at) === day);
  const shown = days.includes(openDay) ? openDay : days[0];
  return (
    <>
      <SelectField
        label={t("day")}
        value={shown}
        onChange={(next) => {
          setOpenDay(next);
          onChoose("");
        }}
        options={days.map((day) => ({ value: day, label: formatDate(locale, inDay(day)[0], { dateStyle: "full", timeZone }) }))}
      />
      <fieldset className="visit-times">
        <legend className="ui-label">{t("dueTime")}</legend>
        {inDay(shown).map((at) => (
          <label key={at} className="visit-time">
            <input type="radio" name="time" value={at} checked={chosen === at} onChange={() => onChoose(at)} />
            {formatDate(locale, at, { timeStyle: "short", timeZone })}
          </label>
        ))}
      </fieldset>
    </>
  );
}
