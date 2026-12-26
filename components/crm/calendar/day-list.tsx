"use client";

import Link from "next/link";
import { useFormat, useWorkspace } from "@/components/invizo/layout/workspace-context";
import type { EventView } from "@/lib/calendar/events";
import { localTime, momentOf, type Day } from "@/lib/calendar/time";
import { useT } from "@/lib/i18n/client";

/** A day in order: when, where, with whom, and how long until the next one. */
export function DayList({ events, onOpen, gaps }: { events: EventView[]; onOpen: (event: EventView) => void; gaps?: boolean }) {
  const t = useT("calendar");
  const format = useFormat();
  // The name usually repeats the type and the place, then the type alone says it.
  const aboutOf = ({ type, name, place }: EventView) => {
    const kind = type && t(`type_${type}`);
    return place && !name.includes(place) ? [kind, name].filter(Boolean).join(", ") : kind;
  };
  return (
    <ol className="cal-list">
      {events.map((event, index) => {
        const next = events[index + 1];
        const minutes = next ? Math.round((Date.parse(next.startsAt) - Date.parse(event.endsAt)) / 60_000) : 0;
        const wait =
          minutes >= 60 ? `${Math.floor(minutes / 60)} h${minutes % 60 ? ` ${minutes % 60} min` : ""}` : `${minutes} min`;
        return (
          <li key={event.id}>
            <div className="cal-list-row" data-done={event.status === "DONE" || undefined}>
              <span className="num cal-list-time">
                {format.time(event.startsAt)}
                <span className="muted">{format.time(event.endsAt)}</span>
              </span>
              <span className="cal-list-text">
                <button type="button" className="cal-list-open" onClick={() => onOpen(event)}>
                  {event.place ?? event.name}
                </button>
                <span className="muted">{aboutOf(event)}</span>
                {event.contacts.length ? (
                  <span>
                    {event.contacts.map((contact, at) => (
                      <span key={contact.id}>
                        {at ? ", " : ""}
                        <Link className="link" href={`/contacts/${contact.id}`}>
                          {contact.name}
                        </Link>
                      </span>
                    ))}
                  </span>
                ) : null}
              </span>
            </div>
            {gaps && next && minutes >= 0 ? (
              <p className="cal-gap">{minutes ? t("gap", { time: wait }) : t("back_to_back")}</p>
            ) : null}
          </li>
        );
      })}
    </ol>
  );
}

/** Several days below each other, empty days left out. */
export function DayGroups({ days, events, onOpen }: { days: Day[]; events: EventView[]; onOpen: (event: EventView) => void }) {
  const t = useT("calendar");
  const format = useFormat();
  const { timeZone } = useWorkspace();
  const today = localTime(new Date(), timeZone).day;
  return days
    .map((day) => ({ day, items: events.filter((event) => localTime(new Date(event.startsAt), timeZone).day === day) }))
    .filter((group) => group.items.length)
    .map(({ day, items }) => (
      <section key={day} className="cal-group" aria-label={format.day(momentOf(day, 720, timeZone))}>
        <h2 className="crm-heading">
          {day === today ? `${t("today")}, ` : ""}
          {format.day(momentOf(day, 720, timeZone))}
        </h2>
        <DayList events={items} onOpen={onOpen} />
      </section>
    ));
}
