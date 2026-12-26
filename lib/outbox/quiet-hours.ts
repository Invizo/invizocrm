export type QuietHours = { quietFrom: number | null; quietTo: number | null; timeZone: string };

const minuteOf = (at: Date, timeZone: string) => {
  const parts = new Intl.DateTimeFormat("en", { hour: "numeric", minute: "numeric", hourCycle: "h23", timeZone }).formatToParts(
    at,
  );
  const read = (type: string) => Number(parts.find((part) => part.type === type)?.value ?? 0);
  return read("hour") * 60 + read("minute");
};

/** The end of the quiet hours when `at` lies in them, otherwise null. Hours may run over midnight. */
export function quietUntil(at: Date, { quietFrom, quietTo, timeZone }: QuietHours): Date | null {
  if (quietFrom === null || quietTo === null || quietFrom === quietTo) return null;
  const now = minuteOf(at, timeZone);
  const inside = quietFrom < quietTo ? now >= quietFrom && now < quietTo : now >= quietFrom || now < quietTo;
  if (!inside) return null;
  const until = new Date(at.getTime() + ((quietTo - now + 1440) % 1440) * 60_000);
  until.setUTCSeconds(0, 0);
  // The clocks changed in between: an hour too early is put right by the next check, which finds it still quiet.
  return until;
}
