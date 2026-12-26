/** The words for a bulk action's outcome. No server imports: the inbox list uses this in the browser. */
export type SkipReason = "not_found" | "not_yours" | "already" | "solved";

/** What the agent reads for each reason a conversation was left alone. */
export const SKIP_TEXT: Record<SkipReason, string> = {
  not_found: "could not be found",
  not_yours: "belong to another agent",
  already: "were already that way",
  solved: "are solved and cannot be snoozed",
};

export type BulkResult = { changed: number; skipped: { reason: SkipReason; count: number }[] };

/** "8 solved. 2 skipped: belong to another agent." */
export function bulkSummary(verb: string, result: BulkResult) {
  const done = `${result.changed} ${verb}.`;
  if (!result.skipped.length) return done;
  const total = result.skipped.reduce((sum, entry) => sum + entry.count, 0);
  return `${done} ${total} skipped: ${result.skipped.map((entry) => (result.skipped.length > 1 ? `${entry.count} ${SKIP_TEXT[entry.reason]}` : SKIP_TEXT[entry.reason])).join(", ")}.`;
}
