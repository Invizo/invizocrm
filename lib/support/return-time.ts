const dayOf = (date: Date, timeZone?: string) => {
  const parts = Object.fromEntries(
    new Intl.DateTimeFormat("en-US", { timeZone, year: "numeric", month: "numeric", day: "numeric" })
      .formatToParts(date)
      .map((p) => [p.type, Number(p.value)]),
  );
  return Date.UTC(parts.year, parts.month - 1, parts.day) / 86_400_000;
};

/** "today at 3:00 PM", "tomorrow at 9:00 AM" or "on Monday at 9:00 AM", in the reader's language and clock. */
export function returnTime(at: string, lang: string, now = new Date(), timeZone?: string): string {
  const moment = new Date(at);
  const days = dayOf(moment, timeZone) - dayOf(now, timeZone);
  const clock = new Intl.DateTimeFormat(lang, { hour: "numeric", minute: "2-digit", timeZone }).format(moment);
  const near = days === 0 || days === 1;
  // A return more than six days away needs its date, or "Friday" would be read as this Friday.
  const day = near
    ? new Intl.RelativeTimeFormat(lang, { numeric: "auto" }).format(days, "day")
    : new Intl.DateTimeFormat(
        lang,
        days < 7 ? { weekday: "long", timeZone } : { weekday: "long", day: "numeric", month: "long", timeZone },
      ).format(moment);
  if (lang.slice(0, 2) !== "en") return `${day}, ${clock}`;
  return `${near ? day : `on ${day}`} at ${clock}`;
}
