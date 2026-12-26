import { may, readableWhere } from "@/lib/access/permissions";
import { workspaceDb, workspaceTx, type Tx } from "@/lib/db";
import { diff, recordChange } from "@/lib/history/record";
import { forbidden, invalid } from "@/lib/http/errors";
import { DEFINITIONS } from "@/lib/records/definitions";
import { factsOf, findReadable, type By, type Row } from "@/lib/records/engine";
import { toInternational } from "@/lib/records/values";

export type Match = { slug: "leads" | "contacts"; id: string; name: string; through: string };

const words = (values: (string | null | undefined)[]) => [
  ...new Set(
    values
      .flatMap((value) => (value ?? "").split(/[,;\n]/))
      .map((value) => value.trim())
      .filter(Boolean),
  ),
];

/** Leads and contacts the person may read that share an email or a phone number, compared in international form. */
export async function findDuplicates(
  by: By,
  input: { emails: (string | null | undefined)[]; phones: (string | null | undefined)[]; exceptId?: string },
  db: Tx = workspaceDb(by.workspaceId),
): Promise<Match[]> {
  const emails = words(input.emails).map((email) => email.toLowerCase());
  const phones = words(input.phones)
    .map((phone) => toInternational(phone, by.workspace.country))
    .filter((phone): phone is string => phone !== null);
  if (!emails.length && !phones.length) return [];
  const not = input.exceptId ? { NOT: { id: input.exceptId } } : {};
  const [contacts, leads] = await Promise.all([
    db.contact.findMany({
      where: {
        AND: [
          { OR: [{ emails: { hasSome: emails } }, { phones: { hasSome: phones } }], ...not },
          readableWhere(by.access, "contact"),
        ],
      },
      take: 5,
    }),
    db.lead.findMany({
      where: {
        AND: [
          { OR: [{ email: { in: emails } }, { phone: { in: phones } }], status: { not: "CONVERTED" }, ...not },
          readableWhere(by.access, "lead"),
        ],
      },
      take: 5,
    }),
  ]);
  const shared = (values: (string | null)[]) => values.find((value) => value && [...emails, ...phones].includes(value)) ?? "";
  return [
    ...contacts.map((row) => ({
      slug: "contacts" as const,
      id: row.id,
      name: row.name,
      through: shared([...row.emails, ...row.phones]),
    })),
    ...leads.map((row) => ({ slug: "leads" as const, id: row.id, name: row.name, through: shared([row.email, row.phone]) })),
  ];
}

/** Fields that hold one value, where the person chooses. Lists are joined. */
export const MERGE_CHOICES = ["name", "address", "assignedToId"] as const;
const JOINED = ["emails", "phones", "types", "tags", "companyIds", "teamIds", "collaboratorIds"] as const;

/** Tables that point at a contact by its id. Kinds of records added later join here. */
export const CONTACT_LINKS = [
  { model: "lead", field: "contactId" },
  { model: "request", field: "contactId" },
  { model: "eventLink", field: "contactId" },
  { model: "offer", field: "contactId" },
  { model: "supportTicket", field: "contactId" },
  { model: "callbackRequest", field: "contactId" },
] as const;
/** Tables that hold several contacts in a list. */
export const CONTACT_LISTS = [
  { model: "event", field: "contactIds" },
  { model: "property", field: "ownerIds" },
] as const;

/** Merges `otherId` into `keepId`. `fromOther` names the fields whose value comes from the other contact. */
export async function mergeContacts(by: By, keepId: string, otherId: string, fromOther: readonly string[]): Promise<void> {
  if (keepId === otherId) throw invalid("Choose two different contacts.");
  const definition = DEFINITIONS.contacts;
  await workspaceTx(by.workspaceId, async (db) => {
    const keep = await findReadable(db, by.access, definition, keepId);
    const other = await findReadable(db, by.access, definition, otherId);
    for (const row of [keep, other]) if (!may(by.access, "contact", "edit", factsOf(row))) throw forbidden();
    const data: Record<string, unknown> = {};
    for (const field of MERGE_CHOICES) data[field] = fromOther.includes(field) ? other[field] : (keep[field] ?? other[field]);
    const list = (row: Row, field: string) => (row[field] as string[] | null) ?? [];
    for (const field of JOINED) data[field] = [...new Set([...list(keep, field), ...list(other, field)])];
    data.mergedIds = [...new Set([...list(keep, "mergedIds"), otherId, ...list(other, "mergedIds")])];

    // Both may be in one deal with the same part, which a deal holds only once.
    const parts = await db.dealContact.findMany({ where: { contactId: { in: [keepId, otherId] } } });
    for (const row of parts.filter((entry) => entry.contactId === otherId))
      if (parts.some((kept) => kept.contactId === keepId && kept.dealId === row.dealId && kept.part === row.part))
        await db.dealContact.delete({ where: { id: row.id } });
      else await db.dealContact.update({ where: { id: row.id }, data: { contactId: keepId } });
    for (const { model, field } of CONTACT_LINKS)
      await (db[model] as unknown as { updateMany: (args: object) => Promise<unknown> }).updateMany({
        where: { [field]: otherId },
        data: { [field]: keepId },
      });
    for (const { model, field } of CONTACT_LISTS) {
      const table = db[model] as unknown as {
        findMany: (args: object) => Promise<{ id: string; [field: string]: unknown }[]>;
        update: (args: object) => Promise<unknown>;
      };
      for (const row of await table.findMany({ where: { [field]: { has: otherId } } })) {
        const ids = (row[field] as string[]).map((id) => (id === otherId ? keepId : id));
        await table.update({ where: { id: row.id }, data: { [field]: [...new Set(ids)] } });
      }
    }
    const where = { recordType: "contact", recordId: otherId };
    for (const table of [db.note, db.file, db.consent, db.notification, db.task, db.callLog])
      await (table as unknown as { updateMany: (args: object) => Promise<unknown> }).updateMany({
        where,
        data: { recordId: keepId },
      });
    await db.contact.delete({ where: { id: otherId } });
    const after = await db.contact.update({ where: { id: keepId }, data });
    const changes = diff(keep, after as unknown as Row, ["name", "address", "emails", "phones", "types", "tags"]);
    await recordChange(
      db,
      by.workspaceId,
      by.actor,
      "merged",
      { type: "contact", id: keepId, label: after.name },
      { ...changes, mergedWith: { from: null, to: other.name } },
    );
  });
}
