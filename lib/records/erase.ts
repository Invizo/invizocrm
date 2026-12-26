import { eraseMail } from "@/lib/mailbox/on-records";
import { personRef } from "@/lib/mailbox/access";
import { Prisma, type Contact, type File, type Lead } from "@prisma/client";
import { EVENT_WORDS } from "@/lib/calendar/words";
import { permission } from "@/lib/access/permissions";
import { workspaceTx, type Tx } from "@/lib/db";
import { deleteObjects } from "@/lib/files/storage";
import { deleteStored } from "@/lib/files/upload";
import { recordChange } from "@/lib/history/record";
import { forbidden, invalid } from "@/lib/http/errors";
import { subjectsOf, type Subject } from "@/lib/records/attached";
import type { RecordDefinition } from "@/lib/records/definitions";
import { findReadable, type By } from "@/lib/records/engine";
import { toInternational } from "@/lib/records/values";
import { eraseConversations } from "@/lib/support/erase";

export const ERASED_NAME = "Erased person";

/**
 * Removes what identifies a person from a lead or contact and everything attached to it. The empty record stays, so
 * figures and dates of other records keep their meaning. Cannot be undone.
 */
export async function erasePerson(by: By, definition: RecordDefinition, id: string): Promise<void> {
  if (!permission(by.access, "erase")) throw forbidden();
  if (definition.type !== "lead" && definition.type !== "contact") throw invalid("Only people can be erased.");
  const stored = await workspaceTx(
    by.workspaceId,
    async (db): Promise<Stored> => {
      const row = await findReadable(db, by.access, definition, id);
      const contactId = definition.type === "contact" ? id : (row.contactId as string | null);
      const contact = contactId ? await db.contact.findFirst({ where: { id: contactId } }) : null;
      const contactIds = contact ? [contact.id, ...contact.mergedIds] : [];
      const leads = await db.lead.findMany({
        where: { OR: [{ contactId: { in: contactIds } }, ...(definition.type === "lead" ? [{ id }] : [])] },
      });
      const leadIds = leads.map((lead) => lead.id);
      const subjects = [
        ...contactIds.map((recordId) => ({ recordType: "contact", recordId })),
        ...leadIds.map((recordId) => ({ recordType: "lead", recordId })),
        ...(await subjectsOf(db, definition, row)),
      ];
      const emails = [...(contact?.emails ?? []), ...leads.map((lead) => lead.email)].filter((v): v is string => Boolean(v));
      const phones = [...(contact?.phones ?? []), ...leads.map((lead) => lead.phone)].filter((v): v is string => Boolean(v));

      const found = await wipePeople(db, by.workspace.country, { contact, leads, subjects, emails, phones });
      await recordChange(db, by.workspaceId, by.actor, "erased", { type: definition.type, id, label: ERASED_NAME });
      return found;
    },
    { timeout: 60_000 },
  );
  await deleteWiped(stored);
}

export type Stored = { files: File[]; pictures: string[] };
/** After the database: a stored file without a row is unreachable, a row without its file would be an error. */
export async function deleteWiped({ files, pictures }: Stored): Promise<void> {
  await deleteStored(files);
  if (pictures.length) await deleteObjects("PRIVATE", pictures);
}

export type People = {
  contact: Contact | null;
  leads: Lead[];
  subjects: Subject[];
  /** The addresses that belong to nobody else. */
  emails: string[];
  phones: string[];
  /** Set by the retention period: conversations that went on after this stay, and so do blocked addresses. */
  before?: Date;
};

/** The one place that says what identifies a person. Used when somebody erases one, and by the retention periods. */
export async function wipePeople(
  db: Tx,
  country: string,
  { contact, leads, subjects, emails, phones, before }: People,
): Promise<Stored> {
  const contactIds = contact ? [contact.id, ...contact.mergedIds] : [];
  const leadIds = leads.map((lead) => lead.id);
  const erasedAt = new Date();
  await db.lead.updateMany({
    where: { id: { in: leadIds } },
    data: {
      name: ERASED_NAME,
      email: null,
      phone: null,
      message: null,
      timeline: null,
      areas: [],
      tags: [],
      custom: {},
      erasedAt,
    },
  });
  if (contact)
    await db.contact.update({
      where: { id: contact.id },
      data: { name: ERASED_NAME, emails: [], phones: [], address: null, tags: [], companyIds: [], custom: {}, erasedAt },
    });
  const where = { OR: subjects };
  await db.note.deleteMany({ where });
  await db.consent.deleteMany({ where });
  await db.notification.deleteMany({ where });
  await db.task.deleteMany({ where });
  // When and how long a call was stays; with whom and what was said does not.
  await db.callLog.updateMany({ where, data: { phone: null, note: null } });
  const events = await db.event.findMany({
    where: { OR: [{ contactIds: { hasSome: contactIds } }, { leadId: { in: leadIds } }] },
  });
  for (const event of events) {
    const name = [EVENT_WORDS[event.type], event.propertyId ? event.place : null].filter(Boolean).join(", ");
    await db.event.update({
      where: { id: event.id },
      data: { name, notes: null, feedback: null, visit: Prisma.DbNull, ...(!event.propertyId && { place: null }) },
    });
    await db.$executeRaw`SELECT erase_history_values('event', ${event.id})`;
  }
  await db.eventLink.deleteMany({ where: { OR: [{ contactId: { in: contactIds } }, { leadId: { in: leadIds } }] } });
  await db.callbackRequest.deleteMany({
    where: { OR: [{ contactId: { in: contactIds } }, { leadId: { in: leadIds } }, { phone: { in: phones } }] },
  });
  await db.request.deleteMany({ where: { contactId: { in: contactIds } } });
  const refs = [...contactIds.map((id) => personRef("contact", id)), ...leadIds.map((id) => personRef("lead", id))];
  const drafts = await eraseMail(db, refs, emails);
  const found = await db.file.findMany({ where: { OR: [...subjects, { recordType: "mailDraft", recordId: { in: drafts } }] } });
  await db.file.deleteMany({ where: { id: { in: found.map((file) => file.id) } } });
  const values = [...emails, ...phones];
  await db.outboxMessage.deleteMany({ where: { OR: [...subjects, { toAddress: { in: values } }] } });
  // The original email of an enquiry says everything about the person.
  await db.enquiry.deleteMany({ where: { leadId: { in: leadIds } } });
  await db.bookingLink.deleteMany({ where: { leadId: { in: leadIds } } });
  for (const value of values)
    await db.$executeRaw`DELETE FROM "Enquiry" WHERE strpos(lower("original"::text), lower(${value})) > 0`;
  await db.ruleRun.deleteMany({ where: { OR: subjects } });
  await db.ruleSignal.deleteMany({ where: { OR: subjects } });
  if (!before) await db.blockedAddress.deleteMany({ where: { value: { in: values } } });
  for (const value of values) {
    // Rows an import refused and jobs that failed keep a copy of what was typed.
    await db.$executeRaw`DELETE FROM "FailedJob" WHERE strpos("data"::text, ${value}) > 0`;
  }
  const chats = await eraseConversations(db, { contactIds, leadIds, emails, phones, country, before });
  await eraseFromDeals(db, contactIds, [contact?.name, ...leads.map((lead) => lead.name)]);
  const names = new Set([contact?.name, ...leads.map((lead) => lead.name)].map((name) => name?.trim().toLowerCase()));
  // Cells hold what was typed: any case, several in one cell, numbers in local format.
  const tellsWho = (cell: string) =>
    names.has(cell.trim().toLowerCase()) ||
    cell.split(/[,;\n]/).some((part) => {
      const number = toInternational(part.trim(), country);
      return emails.includes(part.trim().toLowerCase()) || (number !== null && phones.includes(number));
    });
  const imports = await db.import.findMany();
  for (const entry of imports) {
    const rows = entry.refused as { cells: string[] }[];
    const kept = rows.filter((row) => !row.cells.some(tellsWho));
    // A file without a heading line has its first person there.
    const headers = entry.headers.some(tellsWho) ? [] : entry.headers;
    if (kept.length !== rows.length || headers.length !== entry.headers.length)
      await db.import.update({ where: { id: entry.id }, data: { refused: kept, headers } });
  }
  // Rows of files for moving in. They are emptied, not taken out, because the messages of a trial name row numbers.
  for (const { id, rows, headers } of await db.moveFile.findMany({ select: { id: true, rows: true, headers: true } })) {
    const all = rows as (string[] | { row: number; reason: string; cells: string[] })[];
    const theirs = (row: (typeof all)[number]) => (Array.isArray(row) ? row : row.cells).some(tellsWho);
    if (!all.some(theirs) && !headers.some(tellsWho)) continue;
    const left = all.flatMap((row) => (!theirs(row) ? [row] : Array.isArray(row) ? [row.map(() => "")] : []));
    await db.moveFile.update({
      where: { id },
      data: { rows: left, headers: headers.map((cell) => (tellsWho(cell) ? "" : cell)) },
    });
  }
  for (const { recordType, recordId } of subjects) await db.$executeRaw`SELECT erase_history_values(${recordType}, ${recordId})`;
  return { files: found, pictures: chats };
}

/** Amounts and dates of deals and offers stay. A deal named after the person takes the address of its property. */
async function eraseFromDeals(db: Tx, contactIds: string[], names: (string | undefined)[]): Promise<void> {
  const theirs = { contactId: { in: contactIds } };
  const offers = await db.offer.findMany({ where: theirs, select: { id: true } });
  await db.offer.updateMany({ where: theirs, data: { conditions: null } });
  const deals = await db.deal.findMany({
    where: { OR: [{ contacts: { some: theirs } }, { offers: { some: theirs } }] },
    include: { property: { select: { name: true } }, offers: { select: { id: true } } },
  });
  for (const deal of deals) {
    if (names.some((name) => name && deal.name.toLowerCase().includes(name.trim().toLowerCase())))
      await db.deal.update({ where: { id: deal.id }, data: { name: deal.property?.name ?? ERASED_NAME } });
    await db.$executeRaw`SELECT erase_history_values('deal', ${deal.id})`;
  }
  // The history of an offer carries the name of its deal.
  for (const id of new Set([...offers, ...deals.flatMap((deal) => deal.offers)].map((offer) => offer.id)))
    await db.$executeRaw`SELECT erase_history_values('offer', ${id})`;
}
