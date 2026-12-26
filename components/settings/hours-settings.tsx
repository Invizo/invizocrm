"use client";

import { useQuery } from "@tanstack/react-query";
import { useState } from "react";
import { X } from "lucide-react";
import { Card } from "@/components/invizo/ui/card";
import { CardHeader } from "@/components/invizo/ui/card-header";
import { SelectField, TextField } from "@/components/invizo/ui/field";
import { useWorkspace } from "@/components/invizo/layout/workspace-context";
import { LoadError } from "@/components/invizo/ui/load-error";
import { PageHeader } from "@/components/invizo/ui/page-header";
import type { Off, Schedule } from "@/lib/calendar/schedule";
import { request } from "@/lib/http/client";
import { useSave } from "@/lib/http/use-save";
import { useLocale, useT } from "@/lib/i18n/client";
import { formatDate } from "@/lib/i18n/format";

type Person = { id: string; name: string };
type Data = Schedule & { daysOff: Off[] };
const WEEKDAYS = ["1", "2", "3", "4", "5", "6", "7"] as const;

/** When a person can be booked: hours per weekday, travel time, notice and days off. */
export function HoursSettings({ people, zones }: { people: Person[]; zones: { value: string; label: string }[] }) {
  const t = useT("calendar");
  const c = useT("common");
  const { userId } = useWorkspace();
  const [who, setWho] = useState(userId);
  const query = useQuery({ queryKey: ["schedule", who], queryFn: () => request<Data>(`/api/schedule/${who}`) });
  return (
    <>
      <PageHeader title={t("hoursTitle")} subtitle={t("hoursBody")} />
      {people.length > 1 ? (
        <div style={{ maxWidth: 320 }}>
          <SelectField
            label={t("hoursFor")}
            value={who}
            onChange={setWho}
            options={people.map((person) => ({ value: person.id, label: person.name }))}
          />
        </div>
      ) : null}
      {query.data ? (
        <div key={who} style={{ display: "contents" }}>
          <HoursForm who={who} initial={query.data} zones={zones} />
          <DaysOff who={who} list={query.data.daysOff} />
        </div>
      ) : query.isError ? (
        <LoadError message={c("loadFailed", { what: t("hoursTitle") })} onRetry={() => void query.refetch()} />
      ) : (
        <p role="status">{c("loading")}</p>
      )}
    </>
  );
}

function HoursForm({ who, initial, zones }: { who: string; initial: Data; zones: { value: string; label: string }[] }) {
  const t = useT("calendar");
  const c = useT("common");
  const { daysOff: _off, ...schedule } = initial;
  const [values, setValues] = useState<Schedule>(schedule);
  const save = useSave(() => request(`/api/schedule/${who}`, { method: "PUT", body: values }), {
    quiet: true,
    done: t("hoursSaved"),
    refresh: [["schedule", who]],
  });
  const setDay = (day: string, ranges: [string, string][]) => setValues({ ...values, hours: { ...values.hours, [day]: ranges } });
  const minutes = (choices: number[], now: number, none: "noBuffer" | "atOnce") =>
    [...new Set([...choices, now])]
      .sort((a, b) => a - b)
      .map((value) => ({
        value: String(value),
        label: !value
          ? t(none)
          : value % 1440 === 0
            ? t("inDays", { count: value / 1440 })
            : value % 60 === 0
              ? t("inHours", { count: value / 60 })
              : t("inMinutes", { count: value }),
      }));
  const number = (key: "bufferMinutes" | "viewingMinutes" | "valuationMinutes" | "noticeMinutes") => (next: string) =>
    setValues({ ...values, [key]: Number(next) });
  return (
    <form
      style={{ display: "contents" }}
      noValidate
      onSubmit={(event) => {
        event.preventDefault();
        void save.run();
      }}
    >
      <Card>
        <CardHeader>{t("hoursTitle")}</CardHeader>
        <ul className="ui-rows">
          {WEEKDAYS.map((day) => {
            const name = t(`weekday_${day}`);
            const ranges = values.hours[day] ?? [];
            const change = (index: number, side: 0 | 1, next: string) =>
              setDay(
                day,
                ranges.map((range, at) => (at === index ? (side ? [range[0], next] : [next, range[1]]) : range)),
              );
            const error = save.fields[`hours.${day}`];
            return (
              <li key={day} className="hours-row">
                <strong>{name}</strong>
                <div className="hours-ranges">
                  {ranges.length ? null : <span className="muted">{t("notWorking")}</span>}
                  {ranges.map(([from, to], index) => (
                    <span key={index} className="hours-range">
                      <input
                        type="time"
                        className="ui-input"
                        aria-label={t("hoursFrom", { day: name })}
                        value={from}
                        onChange={(event) => change(index, 0, event.target.value)}
                      />
                      <span aria-hidden>{t("to").toLowerCase()}</span>
                      <input
                        type="time"
                        className="ui-input"
                        aria-label={t("hoursTo", { day: name })}
                        value={to}
                        onChange={(event) => change(index, 1, event.target.value)}
                      />
                      <button
                        type="button"
                        className="shell-icon-btn"
                        data-variant="ghost"
                        aria-label={t("removeHours", { from, to, day: name })}
                        onClick={() =>
                          setDay(
                            day,
                            ranges.filter((_, at) => at !== index),
                          )
                        }
                      >
                        <X size={16} strokeWidth={1.75} aria-hidden />
                      </button>
                    </span>
                  ))}
                  {error ? (
                    <p className="ui-error" role="alert">
                      {error}
                    </p>
                  ) : null}
                </div>
                {ranges.length < 4 ? (
                  <button
                    type="button"
                    className="shell-btn"
                    data-size="sm"
                    aria-label={`${t("addHours")}: ${name}`}
                    onClick={() => setDay(day, [...ranges, ranges.length ? ["19:00", "20:00"] : ["09:00", "18:00"]])}
                  >
                    {t("addHours")}
                  </button>
                ) : null}
              </li>
            );
          })}
        </ul>
      </Card>
      <Card>
        <CardHeader>{t("viewings")}</CardHeader>
        <div className="ui-card-body ui-form">
          <div className="ui-form-row">
            <SelectField
              label={t("viewingMinutes")}
              value={String(values.viewingMinutes)}
              onChange={number("viewingMinutes")}
              options={minutes([15, 20, 30, 45, 60, 90], values.viewingMinutes, "noBuffer")}
            />
            <SelectField
              label={t("valuationMinutes")}
              value={String(values.valuationMinutes)}
              onChange={number("valuationMinutes")}
              options={minutes([30, 45, 60, 90, 120], values.valuationMinutes, "noBuffer")}
            />
          </div>
          <div className="ui-form-row">
            <SelectField
              label={t("bufferMinutes")}
              value={String(values.bufferMinutes)}
              onChange={number("bufferMinutes")}
              options={minutes([0, 15, 30, 45, 60, 90], values.bufferMinutes, "noBuffer")}
            />
            <SelectField
              label={t("noticeMinutes")}
              value={String(values.noticeMinutes)}
              onChange={number("noticeMinutes")}
              options={minutes([0, 60, 120, 240, 1440, 2880], values.noticeMinutes, "atOnce")}
            />
          </div>
          <div className="ui-form-row">
            <SelectField
              label={t("timeZone")}
              value={values.timeZone}
              onChange={(timeZone) => setValues({ ...values, timeZone })}
              options={zones}
              error={save.fields.timeZone}
            />
          </div>
          {save.error ? (
            <p className="ui-error" role="alert">
              {save.error.message}
            </p>
          ) : null}
        </div>
      </Card>
      <div>
        <button type="submit" className="shell-btn" data-variant="primary" disabled={save.busy}>
          {c("save")}
        </button>
      </div>
    </form>
  );
}

function DaysOff({ who, list }: { who: string; list: Off[] }) {
  const t = useT("calendar");
  const locale = useLocale();
  const [values, setValues] = useState({ from: "", to: "", reason: "" });
  const refresh = [["schedule", who]];
  const add = useSave(() => request(`/api/schedule/${who}/days-off`, { body: { ...values, to: values.to || values.from } }), {
    quiet: true,
    refresh,
    onDone: () => setValues({ from: "", to: "", reason: "" }),
  });
  const remove = useSave((id: string) => request(`/api/days-off/${id}`, { method: "DELETE" }), { refresh });
  const written = (day: string) => formatDate(locale, `${day}T00:00:00Z`, { dateStyle: "medium", timeZone: "UTC" });
  return (
    <Card>
      <CardHeader>{t("daysOff")}</CardHeader>
      {list.length ? (
        <ul className="ui-rows">
          {list.map((off) => (
            <li key={off.id}>
              <span style={{ flex: 1 }}>
                {off.from === off.to ? written(off.from) : t("offRange", { from: written(off.from), to: written(off.to) })}
                {off.reason ? <span className="muted">, {off.reason}</span> : null}
              </span>
              <button
                type="button"
                className="shell-icon-btn"
                data-variant="ghost"
                aria-label={t("offRemove", { from: written(off.from) })}
                onClick={() => void remove.run(off.id)}
              >
                <X size={16} strokeWidth={1.75} aria-hidden />
              </button>
            </li>
          ))}
        </ul>
      ) : (
        <p className="crm-pad muted">{t("daysOffEmpty")}</p>
      )}
      <form
        className="ui-card-body ui-form crm-fold"
        noValidate
        onSubmit={(event) => {
          event.preventDefault();
          void add.run();
        }}
      >
        <div className="cal-times">
          <TextField
            label={t("offFrom")}
            type="date"
            value={values.from}
            onChange={(from) => setValues({ ...values, from })}
            error={add.fields.from}
          />
          <TextField
            label={t("offTo")}
            type="date"
            min={values.from}
            value={values.to}
            onChange={(to) => setValues({ ...values, to })}
            error={add.fields.to}
          />
          <TextField
            label={t("offReason")}
            optional
            value={values.reason}
            onChange={(reason) => setValues({ ...values, reason })}
          />
        </div>
        <div>
          <button type="submit" className="shell-btn" disabled={add.busy || !values.from}>
            {t("offAdd")}
          </button>
        </div>
      </form>
    </Card>
  );
}
