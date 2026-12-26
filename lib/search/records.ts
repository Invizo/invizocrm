import { levelOf, readableWhere, type Access, type RecordType } from "@/lib/access/permissions";
import type { WorkspaceDb } from "@/lib/db";
import { DEFINITIONS } from "@/lib/records/definitions";
import { mayRead, whereOf, type Row } from "@/lib/records/engine";
import type { FoundRecord } from "@/lib/search/types";

/** How one kind of record is found. `where` limits the query to what the person may read and must be part of it. */
export type Searcher = {
  type: RecordType;
  find: (db: WorkspaceDb, where: ReturnType<typeof readableWhere>, query: string, access: Access) => Promise<FoundRecord[]>;
};

const PER_KIND = 5;

/** Leads, contacts and companies, searched and shown only in fields the person may read. */
export const SEARCHERS: readonly Searcher[] = Object.values(DEFINITIONS).map((definition) => ({
  type: definition.type,
  async find(db, _where, query, access) {
    // The same filter the list uses, so the two cannot drift apart.
    const where = await whereOf(db, access, definition, { q: query });
    const table = db[definition.model] as unknown as { findMany: (args: object) => Promise<Row[]> };
    const rows = await table.findMany({ where, orderBy: [{ updatedAt: "desc" }, { id: "desc" }], take: PER_KIND });
    return rows.map((row) => {
      const detail = mayRead(access, definition, definition.detail) ? row[definition.detail] : null;
      return {
        type: definition.type,
        id: row.id,
        label: row.name,
        detail: Array.isArray(detail) ? String(detail[0] ?? "") : String(detail ?? ""),
        href: `/${definition.slug}/${row.id}`,
        group: definition.slug,
      };
    });
  },
}));

/** Records matching the words, of the kinds and within the limits the person may read. */
export async function searchRecords(
  { access, db }: { access: Access; db: WorkspaceDb },
  query: string,
  searchers: readonly Searcher[] = SEARCHERS,
): Promise<FoundRecord[]> {
  const wanted = query.trim().slice(0, 100);
  if (wanted.length < 2) return [];
  const found = await Promise.all(
    searchers
      .filter((searcher) => levelOf(access, searcher.type, "read") !== "no")
      .map((searcher) => searcher.find(db, readableWhere(access, searcher.type), wanted, access)),
  );
  return found.flat();
}
