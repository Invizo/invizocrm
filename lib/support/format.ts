/** What the inbox and notifications call someone who has given no name, email or phone number. */
export const ANONYMOUS_SENDER = "Visitor";

/** The best name there is for the visitor of a conversation. */
export const visitorName = (ticket: {
  requesterName: string | null;
  requesterEmail: string | null;
  requesterPhone?: string | null;
}) => ticket.requesterName || ticket.requesterEmail || ticket.requesterPhone || ANONYMOUS_SENDER;

export function relativeTime(date: Date, now = new Date()) {
  const seconds = Math.max(0, Math.round((now.getTime() - date.getTime()) / 1000));
  if (seconds < 60) return "now";
  const minutes = Math.floor(seconds / 60);
  if (minutes < 60) return `${minutes} min`;
  const hours = Math.floor(minutes / 60);
  if (hours < 24) return `${hours} h`;
  const days = Math.floor(hours / 24);
  if (days === 1) return "Yesterday";
  if (days < 7) return `${days} d`;
  return date.toLocaleDateString("en", { month: "short", day: "numeric" });
}

export function initials(name: string) {
  const parts = name
    .replace(/[^\p{L}\p{N} ]/gu, "")
    .trim()
    .split(/\s+/)
    .filter(Boolean);
  return ((parts[0]?.[0] ?? "?") + (parts.length > 1 ? parts[parts.length - 1][0] : "")).toUpperCase();
}
