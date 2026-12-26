"use client";

import { useSyncExternalStore } from "react";
import { useFormat, useWorkspace } from "@/components/invizo/layout/workspace-context";
import { askFirst } from "@/components/invizo/ui/confirm";
import type { EventView } from "@/lib/calendar/events";
import { clockOf, localTime, minutesOf, momentOf } from "@/lib/calendar/time";
import { request, RequestError } from "@/lib/http/client";
import { useSave } from "@/lib/http/use-save";
import { useT } from "@/lib/i18n/client";

type Overlap = { name: string; startsAt: string; endsAt: string };
export const overlapsOf = (error: unknown): Overlap[] | null =>
  error instanceof RequestError && error.code === "overlap" ? (error.details.events as Overlap[]) : null;

/** "Thu, Dec 24, 3:00 to 3:30 PM" in the workspace's time zone. */
export function useSpan() {
  const format = useFormat();
  const { timeZone } = useWorkspace();
  return (from: string | Date, to: string | Date): string => {
    const sameDay = localTime(new Date(from), timeZone).day === localTime(new Date(to), timeZone).day;
    const start = `${format.day(from)}, ${format.time(from)}`;
    return `${start} to ${sameDay ? "" : `${format.day(to)}, `}${format.time(to)}`;
  };
}

/** Moves an event after dragging or with the keyboard. Asks first when contacts will hear about it or it overlaps. */
export function useMoveEvent() {
  const t = useT("calendar");
  const span = useSpan();
  return useSave(
    async ({ event, start }: { event: EventView; start: Date }): Promise<boolean> => {
      const end = new Date(start.getTime() + Date.parse(event.endsAt) - Date.parse(event.startsAt));
      const names = event.contacts.map((contact) => contact.name).join(", ");
      const time = span(start, end);
      if (names && !(await askFirst(t("moveQuestion", { time, names }), t("move"), "plain"))) return false;
      const send = (force: boolean) =>
        request(`/api/events/${event.id}`, {
          method: "PATCH",
          body: { startsAt: start.toISOString(), endsAt: end.toISOString(), force },
        });
      try {
        await send(false);
      } catch (error) {
        const overlaps = overlapsOf(error);
        if (!overlaps) throw error;
        const events = overlaps
          .map((entry) => t("overlapLine", { name: entry.name, time: span(entry.startsAt, entry.endsAt) }))
          .join("; ");
        if (!(await askFirst(t("overlapQuestion", { events }), t("overlapSave"), "plain"))) return false;
        await send(true);
      }
      return true;
    },
    {
      refresh: [["events"]],
      done: (moved, { event, start }) =>
        moved
          ? t("moved", { time: span(start, new Date(start.getTime() + Date.parse(event.endsAt) - Date.parse(event.startsAt))) })
          : "",
    },
  );
}

/** Day and time fields for a moment, in the workspace's time zone. */
export const partsOf = (at: Date, timeZone: string) => {
  const { day, minutes } = localTime(at, timeZone);
  return { day, time: clockOf(minutes) };
};
export const momentFrom = (day: string, time: string, timeZone: string): Date | null => {
  const minutes = minutesOf(time);
  return day && minutes !== null ? momentOf(day, minutes, timeZone) : null;
};

const PHONE = "(max-width: 767px)";
/** True on a phone-sized window, where a week does not fit side by side. */
export const useIsPhone = (): boolean =>
  useSyncExternalStore(
    (listen) => {
      const media = window.matchMedia(PHONE);
      media.addEventListener("change", listen);
      return () => media.removeEventListener("change", listen);
    },
    () => window.matchMedia(PHONE).matches,
    () => false,
  );
