import type { Tx } from "@/lib/db";
import type { RecordDefinition } from "@/lib/records/definitions";
import type { Row } from "@/lib/records/engine";

export type Subject = { recordType: string; recordId: string };

/**
 * Everything whose notes, files and consent belong to this record: itself, contacts merged into it, and the leads a
 * contact came from.
 */
export async function subjectsOf(db: Tx, definition: RecordDefinition, row: Row): Promise<Subject[]> {
  const ids = [row.id, ...((row.mergedIds as string[] | undefined) ?? [])];
  const own = ids.map((recordId) => ({ recordType: definition.type as string, recordId }));
  if (definition.type !== "contact") return own;
  const leads = await db.lead.findMany({ where: { contactId: { in: ids } }, select: { id: true } });
  return [...own, ...leads.map((lead) => ({ recordType: "lead", recordId: lead.id }))];
}
