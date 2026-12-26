"use client";

import { useEffect, useRef, useState } from "react";
import { useFormat, useWorkspace } from "@/components/invizo/layout/workspace-context";
import type { EventView } from "@/lib/calendar/events";
import { placeEvents } from "@/lib/calendar/layout";
import { addDays, localTime, momentOf, type Day } from "@/lib/calendar/time";
import { useT } from "@/lib/i18n/client";

const HOUR = 48;
const STEP = 15;
const HOURS = Array.from({ length: 24 }, (_, hour) => hour);

/** Days side by side with the hours down the page. Events are dragged, or moved with Alt and the arrow keys. */
export function TimeGrid({
  days,
  events,
  onOpen,
  onMove,
  onAdd,
  hidden,
}: {
  days: Day[];
  events: EventView[];
  onOpen: (event: EventView) => void;
  onMove: (event: EventView, start: Date) => Promise<unknown>;
  onAdd: (start: Date) => void;
  /** The same events are listed beside the grid, so a screen reader hears them once. */
  hidden?: boolean;
}) {
  const t = useT("calendar");
  const format = useFormat();
  const { timeZone } = useWorkspace();
  const scroller = useRef<HTMLDivElement>(null);
  const columns = useRef<HTMLDivElement>(null);
  const drag = useRef<{ x: number; y: number; id: string; start: Date | null } | null>(null);
  const [moving, setMoving] = useState<{ id: string; start: Date } | null>(null);
  const today = localTime(new Date(), timeZone);

  useEffect(() => {
    if (scroller.current) scroller.current.scrollTop = 8 * HOUR - 8;
  }, []);

  const shifted = (event: EventView, dayShift: number, minuteShift: number): Date => {
    const { day, minutes } = localTime(new Date(event.startsAt), timeZone);
    const next = Math.max(0, Math.min(1440 - STEP, minutes + minuteShift));
    return momentOf(addDays(day, dayShift), next, timeZone);
  };
  const commit = async (event: EventView, start: Date) => {
    if (+start !== Date.parse(event.startsAt)) await onMove(event, start);
    setMoving(null);
  };

  const startOf = (event: EventView) => (moving?.id === event.id ? moving.start : new Date(event.startsAt));
  // All events lie in one layer over the days, so one that moves to another day keeps the mouse and the focus.
  const parts = days.flatMap((day, column) =>
    placeEvents(
      events.flatMap((event) => {
        const start = startOf(event);
        const from = localTime(start, timeZone);
        const to = localTime(new Date(+start + Date.parse(event.endsAt) - Date.parse(event.startsAt)), timeZone);
        if (from.day > day || to.day < day || (to.day === day && to.minutes === 0 && from.day < day)) return [];
        return [{ item: event, from: from.day < day ? 0 : from.minutes, to: to.day > day ? 1440 : to.minutes }];
      }),
    ).map((placed) => ({
      ...placed,
      column,
      // An event over midnight has a piece in each day.
      part: localTime(startOf(placed.item), timeZone).day === day ? "start" : day,
    })),
  );
  const moved = events.find((event) => event.id === moving?.id);

  return (
    // The day is taller than the box, so the keyboard has to reach the box to scroll it, also without events.
    <div
      className="cal-grid-wrap"
      ref={scroller}
      {...(hidden ? { "aria-hidden": true } : { tabIndex: 0, role: "group", "aria-label": t("hoursScroll") })}
    >
      <div className="cal-grid" style={{ "--days": days.length } as React.CSSProperties}>
        <div className="cal-corner" />
        {days.map((day) => {
          const noon = momentOf(day, 720, timeZone);
          return (
            <div key={day} className="cal-day-name" data-today={day === today.day || undefined}>
              {format.day(noon)}
              {day === today.day ? <span className="sr-only">, {t("today")}</span> : null}
            </div>
          );
        })}
        <div className="cal-hours" aria-hidden>
          {HOURS.map((hour) => (
            <span key={hour} style={{ top: hour * HOUR }}>
              {hour ? format.time(momentOf("2026-01-15", hour * 60, timeZone)) : ""}
            </span>
          ))}
        </div>
        <div className="cal-columns" ref={columns} style={{ height: 24 * HOUR }}>
          {days.map((day) => (
            // Clicking an empty place is a shortcut for the button above, which the keyboard reaches.
            // unslop-anything-ignore clickable-div
            <div
              key={day}
              className="cal-column"
              onClick={(event) => {
                const minutes = Math.floor((event.nativeEvent.offsetY / HOUR) * 2) * 30;
                onAdd(momentOf(day, minutes, timeZone));
              }}
            >
              {day === today.day ? <div className="cal-now" style={{ top: (today.minutes / 60) * HOUR }} /> : null}
            </div>
          ))}
          {parts.map(({ item, column, part, top, height, lane, lanes }) => (
            <button
              key={`${item.id}-${part}`}
              type="button"
              tabIndex={hidden ? -1 : undefined}
              className="cal-event"
              data-type={item.type ?? "BUSY"}
              data-short={height < 45 || undefined}
              data-done={item.status === "DONE" || undefined}
              data-moving={moving?.id === item.id || undefined}
              data-fixed={!item.can.edit || undefined}
              style={{
                top: (top / 60) * HOUR,
                height: (height / 60) * HOUR - 2,
                left: `${((column + lane / lanes) / days.length) * 100}%`,
                width: `calc(${100 / lanes / days.length}% - 4px)`,
              }}
              onPointerDown={(event) => {
                if (!item.can.edit || event.button !== 0 || event.pointerType === "touch") return;
                event.currentTarget.setPointerCapture(event.pointerId);
                drag.current = { x: event.clientX, y: event.clientY, id: item.id, start: null };
              }}
              onPointerMove={(event) => {
                const from = drag.current;
                if (!from || from.id !== item.id) return;
                const x = event.clientX - from.x;
                const y = event.clientY - from.y;
                if (!from.start && Math.hypot(x, y) < 5) return;
                const width = columns.current!.clientWidth / days.length;
                const { day: first } = localTime(new Date(item.startsAt), timeZone);
                const index = days.indexOf(first);
                const shift = Math.max(-index, Math.min(days.length - 1 - index, Math.round(x / width)));
                from.start = shifted(item, shift, Math.round(((y / HOUR) * 60) / STEP) * STEP);
                setMoving({ id: item.id, start: from.start });
              }}
              onPointerUp={() => {
                if (drag.current?.start) void commit(item, drag.current.start);
              }}
              onPointerCancel={() => {
                drag.current = null;
                setMoving(null);
              }}
              onClick={() => {
                const dragged = drag.current?.start;
                drag.current = null;
                if (dragged) return;
                if (moving?.id === item.id) void commit(item, moving.start);
                else onOpen(item);
              }}
              onBlur={() => {
                if (moving?.id === item.id && !drag.current) setMoving(null);
              }}
              onKeyDown={(event) => {
                if (event.key === "Escape" && moving) {
                  event.preventDefault();
                  drag.current = null;
                  setMoving(null);
                }
                const step = { ArrowLeft: [-1, 0], ArrowRight: [1, 0], ArrowUp: [0, -STEP], ArrowDown: [0, STEP] }[event.key];
                if (!step || !event.altKey || !item.can.edit) return;
                event.preventDefault();
                const now = { ...item, startsAt: startOf(item).toISOString() };
                const next = shifted(now, step[0], step[1]);
                if (days.includes(localTime(next, timeZone).day)) setMoving({ id: item.id, start: next });
              }}
            >
              <span className="cal-event-time">{format.time(startOf(item))}</span>
              <strong>{item.place ?? item.name}</strong>
              {item.contacts.length ? <span>{item.contacts.map((contact) => contact.name).join(", ")}</span> : null}
            </button>
          ))}
        </div>
      </div>
      <p className="sr-only" role="status">
        {moved && moving
          ? t("movingTo", { name: moved.name, time: `${format.day(moving.start)}, ${format.time(moving.start)}` })
          : ""}
      </p>
    </div>
  );
}
