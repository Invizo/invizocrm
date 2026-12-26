import type { Mailbox } from "@prisma/client";
import type { Tx } from "@/lib/db";
import { personRef, withAddress } from "@/lib/mailbox/access";

/** Which records a message belongs to: the people and companies whose address is in it. */

const CHUNK = 500;
type Participants = { fromAddress: string; toAddresses: string[]; ccAddresses: string[] };
export const participants = (message: Participants) =>
  [...new Set([message.fromAddress, ...message.toAddresses, ...message.ccAddresses])].filter(Boolean);

/** Addresses of the team itself. A letter between two colleagues belongs on nobody's record. */
export async function ownAddresses(db: Tx): Promise<Set<string>> {
  const [members, boxes] = await Promise.all([
    db.membership.findMany({ where: { deactivatedAt: null }, select: { user: { select: { email: true } } } }),
    db.mailbox.findMany({ select: { address: true } }),
  ]);
  return new Set([...members.map((member) => member.user.email.toLowerCase()), ...boxes.map((box) => box.address)]);
}

/** The records of each address. */
export async function peopleOf(db: Tx, addresses: Iterable<string>, own: Set<string>): Promise<Map<string, string[]>> {
  const wanted = [...new Set(addresses)].filter((address) => address && !own.has(address));
  const found = new Map<string, string[]>();
  const add = (address: string, ref: string) => found.set(address, [...(found.get(address) ?? []), ref]);
  for (let at = 0; at < wanted.length; at += CHUNK) {
    const part = wanted.slice(at, at + CHUNK);
    const inPart = new Set(part);
    const [leads, contacts, companies] = await Promise.all([
      db.lead.findMany({ where: { email: { in: part } }, select: { id: true, email: true } }),
      db.contact.findMany({ where: { emails: { hasSome: part } }, select: { id: true, emails: true } }),
      db.company.findMany({ where: { emails: { hasSome: part } }, select: { id: true, emails: true } }),
    ]);
    for (const lead of leads) add(lead.email!, personRef("lead", lead.id));
    for (const contact of contacts)
      for (const email of contact.emails) if (inPart.has(email)) add(email, personRef("contact", contact.id));
    for (const company of companies)
      for (const email of company.emails) if (inPart.has(email)) add(email, personRef("company", company.id));
  }
  return found;
}

export const refsIn = (message: Participants, people: Map<string, string[]>) => [
  ...new Set(participants(message).flatMap((address) => people.get(address) ?? [])),
];

/**
 * Links messages again after records were added or changed: saving a sender as a contact brings their earlier messages
 * onto the contact, and taking an address off a record takes them away again, with the text that was kept for it.
 */
export async function relink(db: Tx, box: Mailbox, since: Date): Promise<void> {
  const where = { updatedAt: { gte: since } };
  const [leads, contacts, companies] = await Promise.all([
    db.lead.findMany({ where, select: { id: true, email: true } }),
    db.contact.findMany({ where, select: { id: true, emails: true } }),
    db.company.findMany({ where, select: { id: true, emails: true } }),
  ]);
  const changed = [
    ...leads.map((lead) => ({ ref: personRef("lead", lead.id), emails: lead.email ? [lead.email] : [] })),
    ...contacts.map((contact) => ({ ref: personRef("contact", contact.id), emails: contact.emails })),
    ...companies.map((company) => ({ ref: personRef("company", company.id), emails: company.emails })),
  ];
  if (!changed.length) return;
  const own = await ownAddresses(db);
  for (let at = 0; at < changed.length; at += CHUNK) {
    const part = changed.slice(at, at + CHUNK);
    const emails = part.flatMap((record) => record.emails).filter((address) => !own.has(address));
    const messages = await db.mailMessage.findMany({
      where: {
        mailboxId: box.id,
        OR: [withAddress(emails), { people: { hasSome: part.map((record) => record.ref) } }],
      },
      select: { id: true, fromAddress: true, toAddresses: true, ccAddresses: true, people: true },
    });
    const people = await peopleOf(db, messages.flatMap(participants), own);
    for (const message of messages) {
      const refs = refsIn(message, people);
      if (refs.length === message.people.length && refs.every((ref) => message.people.includes(ref))) continue;
      await db.mailMessage.update({
        where: { id: message.id },
        data: { people: refs, ...(!refs.length && { text: null, html: null, files: [], snippet: "" }) },
      });
    }
  }
}
