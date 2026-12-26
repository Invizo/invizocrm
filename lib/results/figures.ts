import type { Enquiry } from "@/lib/results/enquiries";

/** No average and no share is shown for fewer records than this. */
export const FEW = 5;
/** Channels are only compared with each other from this many enquiries on. */
export const COMPARABLE = 10;

/** Channels with a name of their own. What an agency writes as a source stays as it is. */
export const CHANNELS = ["chat", "website", "phone", "email", "whatsapp", "sms", "portal", "manual"] as const;

export type Goal = { share: number; minutes: number; from: string | null; until: string | null };
export const GOAL_SHARES = [70, 80, 90, 95] as const;
export const GOAL_MINUTES = [1, 5, 15, 60] as const;
export const DEFAULT_GOAL: Goal = { share: 90, minutes: 5, from: null, until: null };

/** What the agency itself says an enquiry is worth. */
export type Estimate = { fee: number; rate: number };

export const middle = (values: readonly number[]): number => {
  const sorted = [...values].sort((a, b) => a - b);
  const half = sorted.length >> 1;
  return sorted.length % 2 ? sorted[half] : (sorted[half - 1] + sorted[half]) / 2;
};

/** Bands of the first answer, in minutes. */
export const BANDS = [
  [0, 1],
  [1, 5],
  [5, 30],
  [30, 120],
  [120, Infinity],
] as const;

export const peopleIn = (list: readonly Enquiry[]) => new Set(list.map((entry) => entry.person)).size;

/**
 * Every list the results are made of. A number on the page is the length of one of these, and pressing it opens the
 * same list. Example: of 4 messages one got no answer, so `written` has 4, `answered` 3 and `missed` 1.
 */
export function figuresOf(list: readonly Enquiry[], goal: Goal = DEFAULT_GOAL) {
  const written = list.filter((entry) => !entry.typed);
  const answered = written.filter((entry) => entry.by !== null);
  // A call that was picked up was answered, but there was no wait to measure.
  const timed = answered.filter((entry) => entry.wait !== null);
  return {
    all: [...list],
    written,
    answered,
    timed,
    missed: written.filter((entry) => entry.by === null),
    byAssistant: answered.filter((entry) => entry.by === "assistant"),
    byTeam: timed.filter((entry) => entry.by === "team"),
    typed: list.filter((entry) => entry.typed),
    closed: written.filter((entry) => entry.closed),
    caughtWhileClosed: answered.filter((entry) => entry.closed),
    passed: list.filter((entry) => entry.passed !== null),
    visits: list.filter((entry) => entry.visit !== null),
    viewings: list.filter((entry) => entry.visit === "viewing"),
    valuations: list.filter((entry) => entry.visit === "valuation"),
    deals: list.filter((entry) => entry.deal),
    onTime: answered.filter((entry) => (entry.wait ?? 0) <= goal.minutes),
    late: written.filter((entry) => entry.by === null || (entry.wait ?? 0) > goal.minutes),
    solved: list.filter((entry) => entry.solved !== null),
    solvedLate: list.filter((entry) => entry.solved?.late),
    rated: list.filter((entry) => entry.rating !== null),
  };
}
export type Figures = ReturnType<typeof figuresOf>;

export const shareOf = (part: number, whole: number) => (whole ? Math.round((part / whole) * 100) : 0);

/** The same enquiries by channel, the largest first. */
export function byChannel(list: readonly Enquiry[]): [string, Enquiry[]][] {
  const channels = new Map<string, Enquiry[]>();
  for (const entry of list) channels.set(entry.channel, [...(channels.get(entry.channel) ?? []), entry]);
  return [...channels].sort((a, b) => b[1].length - a[1].length || a[0].localeCompare(b[0]));
}

/** Seven weekdays of eight blocks of three hours. */
export const weekGrid = (list: readonly Enquiry[]): Enquiry[][][] =>
  Array.from({ length: 7 }, (_, weekday) =>
    Array.from({ length: 8 }, (_, block) =>
      list.filter((entry) => entry.weekday === weekday && Math.floor(entry.hour / 3) === block),
    ),
  );
