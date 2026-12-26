import type { Prisma } from "@prisma/client";
import { mayField, permission, type Access, type RecordType } from "@/lib/access/permissions";
import type { WorkspaceDb } from "@/lib/db";
import { actorWords } from "@/lib/history/record";

export type HistoryFilter = { recordType?: string; recordId?: string; actorId?: string; before?: string };
export type HistoryRow = {
  id: string;
  at: string;
  by: string;
  byKind: string;
  action: string;
  recordType: string;
  recordId: string;
  recordLabel: string;
  changes: Record<string, { from: unknown; to: unknown }>;
};

const PAGE = 50;

/** A field someone may not read is absent from history too. */
export function readableChanges(access: Access, recordType: string, changes: HistoryRow["changes"]): HistoryRow["changes"] {
  return Object.fromEntries(
    Object.entries(changes).filter(([field]) => field === "name" || mayField(access, recordType as RecordType, field, "read")),
  );
}

/** The workspace's change history, newest first. `before` is the id of the last entry already shown. */
export async function readHistory(
  db: WorkspaceDb,
  access: Access,
  filter: HistoryFilter,
): Promise<{ entries: HistoryRow[]; more: boolean }> {
  const where: Prisma.ChangeEntryWhereInput = {
    recordType: filter.recordType || undefined,
    // Who gets how much of a commission is for people with that permission only.
    ...(!permission(access, "commission") && { NOT: { recordType: "commission" } }),
    recordId: filter.recordId || undefined,
    actorId: filter.actorId || undefined,
  };
  const found = await db.changeEntry.findMany({
    where,
    orderBy: [{ createdAt: "desc" }, { id: "desc" }],
    take: PAGE + 1,
    ...(filter.before && { cursor: { id: filter.before }, skip: 1 }),
  });
  return {
    entries: found.slice(0, PAGE).map((entry) => ({
      id: entry.id,
      at: entry.createdAt.toISOString(),
      by: actorWords(entry),
      byKind: entry.actorKind,
      action: entry.action,
      recordType: entry.recordType,
      recordId: entry.recordId,
      recordLabel: entry.recordLabel,
      changes: readableChanges(access, entry.recordType, entry.changes as HistoryRow["changes"]),
    })),
    more: found.length > PAGE,
  };
}
