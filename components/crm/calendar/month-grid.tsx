"use client";

import { useState } from "react";
import { useFormat, useWorkspace } from "@/components/invizo/layout/workspace-context";
import type { EventView } from "@/lib/calendar/events";
import { addDays, localTime, momentOf, type Day } from "@/lib/calendar/time";
import { useT } from "@/lib/i18n/client";

const SHOWN = 3;

/** The weeks of a month. An event is dragged to another day and keeps its time; the day number opens the day. */
export function MonthGrid({
  days,
  month,
  events,
  onOpen,
  onMove,
  onDay,
}: {
  days: Day[];
  /** "2026-12" */
  month: string;
  events: EventView[];
  onOpen: (event: EventView) => void;
  onMove: (event: EventView, start: Date) => Promise<unknown>;
  onDay: (day: Day) => void;
}) {
  const t = useT("calendar");
  const format = useFormat();
  const { timeZone } = useWorkspace();
  const [over, setOver] = useState<Day | null>(null);
  const [moving, setMoving] = useState<{ id: string; day: Day } | null>(null);
  const today = localTime(new Date(), timeZone).day;
  const dayOf = (event: EventView) => (moving?.id === event.id ? moving.day : localTime(new Date(event.startsAt), timeZone).day);
  const at = (event: EventView, day: Day) => momentOf(day, localTime(new Date(event.startsAt), timeZone).minutes, timeZone);
  const moved = events.find((event) => event.id === moving?.id);
  const move = (event: EventView, day: Day) => {
    setMoving({ id: event.id, day });
    void onMove(event, at(event, day)).finally(() => setMoving(null));
  };
  return (
    <div className="cal-month">
      {days.slice(0, 7).map((day) => (
        <div key={day} className="cal-month-name" aria-hidden>
          {format.day(momentOf(day, 720, timeZone)).split(",")[0]}
        </div>
      ))}
      {days.map((day) => {
        const items = events.filter((event) => dayOf(event) === day);
        // Keeps a dragged or keyboard-moved event visible in a full cell.
        const shown = [...items].sort((a, b) => Number(b.id === moving?.id) - Number(a.id === moving?.id)).slice(0, SHOWN);
        return (
          <div
            key={day}
            className="cal-cell"
            data-other={!day.startsWith(month) || undefined}
            data-over={over === day || undefined}
            onDragOver={(event) => {
              event.preventDefault();
              setOver(day);
            }}
            onDragLeave={() => setOver(null)}
            onDrop={(event) => {
              event.preventDefault();
              setOver(null);
              const found = events.find((entry) => entry.id === event.dataTransfer.getData("text/plain"));
              if (found && dayOf(found) !== day) move(found, day);
            }}
          >
            <button
              type="button"
              className="cal-cell-day num"
              data-today={day === today || undefined}
              aria-label={`${format.day(momentOf(day, 720, timeZone))}, ${items.length}`}
              onClick={() => onDay(day)}
            >
              {Number(day.slice(8))}
              {items.length ? <span className="cal-cell-count">{items.length}</span> : null}
            </button>
            <div className="cal-cell-events">
              {shown.map((event) => (
                <button
                  key={event.id}
                  type="button"
                  className="cal-chip"
                  data-type={event.type ?? "BUSY"}
                  data-moving={moving?.id === event.id || undefined}
                  draggable={event.can.edit}
                  onDragStart={(drag) => drag.dataTransfer.setData("text/plain", event.id)}
                  onClick={() => {
                    if (moving?.id === event.id) move(event, moving.day);
                    else onOpen(event);
                  }}
                  onBlur={() =>
                    setMoving((now) => (now?.id === event.id && document.querySelector("dialog[open]") === null ? null : now))
                  }
                  onKeyDown={(key) => {
                    if (key.key === "Escape") setMoving(null);
                    const step = { ArrowLeft: -1, ArrowRight: 1, ArrowUp: -7, ArrowDown: 7 }[key.key];
                    if (!step || !key.altKey || !event.can.edit) return;
                    key.preventDefault();
                    const next = addDays(dayOf(event), step);
                    if (!days.includes(next)) return;
                    setMoving({ id: event.id, day: next });
                    const { id } = event;
                    requestAnimationFrame(() => document.querySelector<HTMLElement>(`[data-event="${id}"]`)?.focus());
                  }}
                  data-event={event.id}
                >
                  <span className="num">{format.time(event.startsAt)}</span> {event.place ?? event.name}
                </button>
              ))}
              {items.length > SHOWN ? (
                <button type="button" className="cal-more" onClick={() => onDay(day)}>
                  {t("more", { count: items.length - SHOWN })}
                </button>
              ) : null}
            </div>
          </div>
        );
      })}
      <p className="sr-only" role="status">
        {moved && moving ? t("movingTo", { name: moved.name, time: format.dateTime(at(moved, moving.day)) }) : ""}
      </p>
    </div>
  );
}
