export type TicketStatus = "OPEN" | "PENDING" | "SOLVED";
export type AuthorType = "VISITOR" | "AGENT" | "NOTE" | "SYSTEM";

export const TICKET_STATUSES: readonly TicketStatus[] = ["OPEN", "PENDING", "SOLVED"];

/** Notes are for agents only and are never emailed or shown in the widget. */
export function isSendable(author: AuthorType) {
  return author === "AGENT" || author === "SYSTEM";
}

export function isVisibleToVisitor(author: AuthorType) {
  return author !== "NOTE";
}

/** A visitor message reopens a solved or pending ticket; nothing else changes the status on its own. */
export function statusAfterMessage(current: TicketStatus, author: AuthorType, opts: { setPending?: boolean } = {}): TicketStatus {
  if (author === "VISITOR") return "OPEN";
  if (author === "AGENT" && opts.setPending && current !== "SOLVED") return "PENDING";
  return current;
}

/** Only an agent reply counts as the first response; notes and system lines do not. */
export function countsAsFirstResponse(author: AuthorType) {
  return author === "AGENT";
}

export function normalizeTags(tags: readonly string[]) {
  const seen = new Set<string>();
  for (const tag of tags) {
    const clean = tag.trim().toLowerCase().replace(/\s+/g, "-").slice(0, 32);
    if (clean) seen.add(clean);
  }
  return [...seen].sort();
}
