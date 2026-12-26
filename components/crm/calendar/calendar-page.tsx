"use client";

import { keepPreviousData, useQuery } from "@tanstack/react-query";
import { useSearchParams } from "next/navigation";
import { useState } from "react";
import { ChevronLeft, ChevronRight } from "lucide-react";
import { DayGroups, DayList } from "@/components/crm/calendar/day-list";
import { EventDialog } from "@/components/crm/calendar/event-dialog";
import { EventForm } from "@/components/crm/calendar/event-form";
import { MonthGrid } from "@/components/crm/calendar/month-grid";
import { useIsPhone, useMoveEvent } from "@/components/crm/calendar/shared";
import { TimeGrid } from "@/components/crm/calendar/time-grid";
import { useColleagues } from "@/components/crm/records/shared";
import { useFormat, useOffers, useWorkspace } from "@/components/invizo/layout/workspace-context";
import { EmptyState } from "@/components/invizo/ui/empty-state";
import { FilterChip } from "@/components/invizo/ui/filter-chip";
import { LoadError } from "@/components/invizo/ui/load-error";
import { PageHeader } from "@/components/invizo/ui/page-header";
import type { EventView } from "@/lib/calendar/events";
import { addDays, isDay, localTime, momentOf, weekdayOf, type Day } from "@/lib/calendar/time";
import { EVENT_TYPES } from "@/lib/calendar/words";
import { request } from "@/lib/http/client";
import { useT } from "@/lib/i18n/client";

const VIEWS = ["day", "week", "month", "list"] as const;
type View = (typeof VIEWS)[number];
const LIST_DAYS = 30;

const addMonths = (day: Day, count: number): Day => {
  const date = new Date(`${day.slice(0, 7)}-01T00:00:00Z`);
  date.setUTCMonth(date.getUTCMonth() + count);
  return date.toISOString().slice(0, 10);
};

/** Where do I have to be? The day in order with addresses first, wider views beside it. */
export function CalendarPage() {
  const t = useT("calendar");
  const c = useT("common");
  const format = useFormat();
  const offers = useOffers();
  const { timeZone, weekStart: firstDay } = useWorkspace();
  const params = useSearchParams();
  const colleagues = useColleagues();
  const phone = useIsPhone();
  const move = useMoveEvent();
  const [form, setForm] = useState<{ event?: EventView; start?: Date } | null>(null);

  const today = localTime(new Date(), timeZone).day;
  const asked = params.get("view");
  const view: View = VIEWS.find((entry) => entry === asked) ?? "day";
  const date = isDay(params.get("date") ?? "") ? params.get("date")! : today;
  const [person, team, type, open] = ["person", "team", "type", "event"].map((key) => params.get(key));

  const change = (next: Record<string, string | null>) => {
    const query = new URLSearchParams(window.location.search);
    for (const [key, value] of Object.entries(next)) {
      if (value) query.set(key, value);
      else query.delete(key);
    }
    window.history.replaceState(null, "", `?${query}`);
  };

  const weekStart = (day: Day) => addDays(day, -((weekdayOf(day) - firstDay + 7) % 7));
  const first = view === "week" ? weekStart(date) : view === "month" ? weekStart(`${date.slice(0, 7)}-01`) : date;
  // Five weeks when the sixth would lie in the next month altogether.
  const weeks = addDays(first, 35).startsWith(date.slice(0, 7)) ? 42 : 35;
  const count = { day: 1, week: 7, month: weeks, list: LIST_DAYS }[view];
  const days = Array.from({ length: count }, (_, index) => addDays(first, index));
  const range = { from: momentOf(first, 0, timeZone), to: momentOf(addDays(first, count), 0, timeZone) };
  const step = (direction: 1 | -1) =>
    change({
      date: view === "month" ? addMonths(date, direction) : addDays(date, direction * { day: 1, week: 7, list: LIST_DAYS }[view]),
    });

  const query = new URLSearchParams({ from: range.from.toISOString(), to: range.to.toISOString() });
  for (const [key, value] of Object.entries({ person, team, type })) if (value) query.set(key, value);
  const list = useQuery({
    queryKey: ["events", query.toString()],
    queryFn: () => request<{ events: EventView[] }>(`/api/events?${query}`),
    placeholderData: keepPreviousData,
    refetchInterval: 60_000,
  });
  const events = list.data?.events;
  const filtered = Boolean(person || team || type);
  const label = {
    day: format.day(momentOf(date, 720, timeZone)),
    week: `${format.day(momentOf(first, 720, timeZone))} to ${format.day(momentOf(addDays(first, 6), 720, timeZone))}`,
    month: format.month(momentOf(`${date.slice(0, 7)}-15`, 720, timeZone)),
    list: `${format.day(momentOf(first, 720, timeZone))} to ${format.day(momentOf(addDays(first, LIST_DAYS - 1), 720, timeZone))}`,
  }[view];
  // A busy time shows that someone is taken, not what for, so there is nothing to open.
  const show = (event: EventView) => event.open && change({ event: event.id });
  const onMove = (event: EventView, start: Date) => move.run({ event, start });
  const mayAdd = offers("event:create");
  const add = (start?: Date) => mayAdd && setForm({ start });
  const usual = () => (date === today ? undefined : momentOf(date, 600, timeZone));

  const empty = (
    <EmptyState
      title={filtered ? t("nothingFiltered") : view === "day" ? t("nothingDay") : t("nothingRange")}
      body={filtered ? t("nothingFilteredBody") : t("nothingBody")}
      action={
        mayAdd && !filtered ? (
          <button type="button" className="shell-btn" onClick={() => add(usual())}>
            {t("addEvent")}
          </button>
        ) : undefined
      }
    />
  );
  return (
    <div className="crm-page">
      <PageHeader
        title={t("title")}
        subtitle={t("zone", { zone: timeZone.replace(/_/g, " ") })}
        actions={
          mayAdd ? (
            <button type="button" className="shell-btn" data-variant="primary" onClick={() => add(usual())}>
              {t("addEvent")}
            </button>
          ) : null
        }
      />
      <div className="cal-bar">
        <div className="ui-actions">
          <button type="button" className="shell-icon-btn" aria-label={t("earlier")} onClick={() => step(-1)}>
            <ChevronLeft size={18} strokeWidth={1.75} aria-hidden />
          </button>
          <button type="button" className="shell-icon-btn" aria-label={t("later")} onClick={() => step(1)}>
            <ChevronRight size={18} strokeWidth={1.75} aria-hidden />
          </button>
          <button type="button" className="shell-btn" disabled={date === today} onClick={() => change({ date: null })}>
            {t("today")}
          </button>
          <h2 className="cal-label" aria-live="polite">
            {label}
          </h2>
        </div>
        <div className="shell-segment" role="group" aria-label={t("view")}>
          {VIEWS.map((entry) => (
            <button
              key={entry}
              type="button"
              aria-pressed={view === entry}
              onClick={() => change({ view: entry === "day" ? null : entry })}
            >
              {t(`view_${entry}`)}
            </button>
          ))}
        </div>
      </div>
      <div className="crm-filters">
        <FilterChip
          label={t("person")}
          value={person}
          onChange={(next) => change({ person: next })}
          options={[
            { value: "me", label: t("me") },
            ...(colleagues.data?.people ?? []).map((entry) => ({ value: entry.id, label: entry.name })),
          ]}
        />
        {colleagues.data?.teams.length ? (
          <FilterChip
            label={t("team")}
            value={team}
            onChange={(next) => change({ team: next })}
            options={colleagues.data.teams.map((entry) => ({ value: entry.id, label: entry.name }))}
          />
        ) : null}
        <FilterChip
          label={t("type")}
          value={type}
          onChange={(next) => change({ type: next })}
          options={EVENT_TYPES.map((value) => ({ value, label: t(`type_${value}`) }))}
        />
      </div>
      {list.isError && !events ? (
        <LoadError
          message={`${c("loadFailed", { what: t("title") })} ${c("loadFailedWhy")}`}
          onRetry={() => void list.refetch()}
        />
      ) : !events ? (
        <p role="status">{c("loading")}</p>
      ) : (
        <div aria-busy={list.isPlaceholderData || undefined} className="cal-body" data-view={view}>
          {view === "day" ? (
            <>
              <div className="cal-day">{events.length ? <DayList events={events} onOpen={show} gaps /> : empty}</div>
              {phone ? null : <TimeGrid key={first} days={days} events={events} onOpen={show} onMove={onMove} onAdd={add} />}
            </>
          ) : view === "week" && !phone ? (
            <>
              <TimeGrid key={first} days={days} events={events} onOpen={show} onMove={onMove} onAdd={add} />
              <p className="ui-hint">{t("gridHint")}</p>
            </>
          ) : view === "month" ? (
            <MonthGrid
              days={days}
              month={date.slice(0, 7)}
              events={events}
              onOpen={show}
              onMove={onMove}
              onDay={(day) => change({ view: null, date: day })}
            />
          ) : events.length ? (
            <DayGroups days={days} events={events} onOpen={show} />
          ) : (
            empty
          )}
        </div>
      )}
      {open && !form ? (
        <EventDialog
          id={open}
          onClose={() => change({ event: null })}
          onEdit={(event) => {
            change({ event: null });
            setForm({ event });
          }}
        />
      ) : null}
      {form ? <EventForm event={form.event} from={{ start: form.start }} onClose={() => setForm(null)} /> : null}
    </div>
  );
}
