import type { Prisma } from "@prisma/client";

export type InboxView =
  "inbox" | "mine" | "unassigned" | "unread" | "starred" | "pending" | "snoozed" | "solved" | "mentions" | "spam";

export const INBOX_VIEWS: readonly { id: InboxView; label: string }[] = [
  { id: "mine", label: "Mine" },
  { id: "unassigned", label: "Unassigned" },
  { id: "inbox", label: "Open" },
  { id: "unread", label: "Unread" },
  { id: "pending", label: "Waiting for the visitor" },
  { id: "snoozed", label: "Snoozed" },
  { id: "mentions", label: "Mentions" },
  { id: "starred", label: "Starred" },
  { id: "solved", label: "Solved" },
  { id: "spam", label: "Spam" },
];

export function isInboxView(value: unknown): value is InboxView {
  return INBOX_VIEWS.some((v) => v.id === value);
}

/**
 * A snoozed conversation is out of the working views until its time passes. The clause compares against `now`,
 * so it is back the moment the time passes even if the wake job has not run yet. It sits under `AND` so a
 * caller's own `OR` (search) and `NOT` (junior queue) cannot overwrite it: callers that set `AND` merge this one in.
 */
export function awakeWhere(now: Date): Prisma.SupportTicketWhereInput {
  return { OR: [{ snoozedUntil: null }, { snoozedUntil: { lte: now } }] };
}

/**
 * The one place a view turns into a where clause, so a count and its list can never disagree.
 * `ids` carries the sets kept per person (unread, starred, mentions) that a plain where clause cannot express.
 */
export function viewWhere(view: InboxView, userId: string, ids: string[] = [], now = new Date()): Prisma.SupportTicketWhereInput {
  const live = { isSpam: false };
  const awake = { AND: [awakeWhere(now)] };
  switch (view) {
    case "inbox":
      return { ...live, ...awake, status: "OPEN" };
    case "mine":
      return { ...live, ...awake, assigneeId: userId, status: { not: "SOLVED" } };
    case "unassigned":
      return { ...live, ...awake, assigneeId: null, status: "OPEN" };
    case "unread":
      return { ...live, ...awake, id: { in: ids }, status: { not: "SOLVED" } };
    case "snoozed":
      return { ...live, snoozedUntil: { gt: now }, status: { not: "SOLVED" } };
    case "starred":
    case "mentions":
      return { ...live, id: { in: ids } };
    case "pending":
      return { ...live, status: "PENDING" };
    case "solved":
      return { ...live, status: "SOLVED" };
    case "spam":
      return { isSpam: true };
  }
}

export type Cursor = { at: Date; id: string };

export function encodeCursor(row: { lastActivityAt: Date; id: string }) {
  return `${row.lastActivityAt.toISOString()}|${row.id}`;
}

export function decodeCursor(raw: string | null | undefined): Cursor | null {
  if (!raw) return null;
  const [iso, id] = raw.split("|");
  const at = new Date(iso);
  if (!id || Number.isNaN(at.getTime())) return null;
  return { at, id };
}

/** Keyset condition for "older than the cursor" under the order (lastActivityAt desc, id desc). */
export function afterCursor(cursor: Cursor | null): Prisma.SupportTicketWhereInput {
  if (!cursor) return {};
  return { OR: [{ lastActivityAt: { lt: cursor.at } }, { lastActivityAt: cursor.at, id: { lt: cursor.id } }] };
}

export const SNOOZE_MAX_DAYS = 90;

export type SnoozePreset = "later" | "tomorrow" | "monday";

/** The moment a preset means, in the clock of whoever asks: three hours on, tomorrow at 9:00, or the coming Monday at 9:00. */
export function snoozePreset(preset: SnoozePreset, now = new Date()): Date {
  if (preset === "later") return new Date(now.getTime() + 3 * 3_600_000);
  const at = new Date(now);
  at.setHours(9, 0, 0, 0);
  at.setDate(at.getDate() + (preset === "tomorrow" ? 1 : (8 - at.getDay()) % 7 || 7));
  return at;
}

/** Why a snooze time is refused, or null when it is fine: it must be ahead of now and within 90 days. */
export function snoozeTimeError(until: Date, now = new Date()): string | null {
  if (Number.isNaN(until.getTime())) return "Pick a date and time to snooze until.";
  if (until.getTime() <= now.getTime()) return "Pick a time in the future.";
  if (until.getTime() - now.getTime() > SNOOZE_MAX_DAYS * 86_400_000) return `Snooze for ${SNOOZE_MAX_DAYS} days at most.`;
  return null;
}
