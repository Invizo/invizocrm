import type { Channel } from "@/lib/channels/types";
import { workspaceTx, type Tx } from "@/lib/db";
import { SYSTEM_ACTOR } from "@/lib/history/record";
import { writeConsent } from "@/lib/records/consent";
import { DEFINITIONS } from "@/lib/records/definitions";
import type { Row } from "@/lib/records/engine";

export const consentChannel = (channel: Channel) => (channel === "SMS" ? ("TEXT" as const) : ("WHATSAPP" as const));

/** The leads and contacts with this number, contacts first. Nobody's rights are asked: only the worker uses this. */
export async function peopleWith(db: Tx, phone: string) {
  const [contacts, leads] = await Promise.all([
    db.contact.findMany({ where: { phones: { has: phone }, erasedAt: null }, orderBy: { updatedAt: "desc" }, take: 20 }),
    db.lead.findMany({ where: { phone, erasedAt: null }, orderBy: { updatedAt: "desc" }, take: 20 }),
  ]);
  return { contacts, leads };
}

async function write(workspaceId: string, channel: Channel, address: string, allowed: boolean, source: string): Promise<void> {
  const consent = consentChannel(channel);
  await workspaceTx(workspaceId, async (db) => {
    const { contacts, leads } = await peopleWith(db, address);
    const input = { channel: consent, allowed, source };
    const by = { workspaceId, actor: SYSTEM_ACTOR };
    // The same notice can come twice. It is one statement of the person, so it is written down once.
    const said = async (recordId: string) => {
      const last = await db.consent.findFirst({ where: { recordId, channel: consent }, orderBy: { createdAt: "desc" } });
      return last?.allowed === allowed && last.source === source;
    };
    for (const row of contacts)
      if (!(await said(row.id))) await writeConsent(db, by, DEFINITIONS.contacts, row as unknown as Row, input);
    for (const row of leads)
      if (!(await said(row.id))) await writeConsent(db, by, DEFINITIONS.leads, row as unknown as Row, input);
    // The number itself decides, also when it is on no record yet.
    if (allowed) await db.blockedAddress.deleteMany({ where: { channel: consent, value: address } });
    else await db.blockedAddress.createMany({ data: [{ workspaceId, channel: consent, value: address }], skipDuplicates: true });
  });
}

/** Consent ends for this channel only. Text messages, WhatsApp, email and calls are each agreed to on their own. */
export const stopContact = (workspaceId: string, channel: Channel, address: string, source: string) =>
  write(workspaceId, channel, address, false, source);
export const startContact = (workspaceId: string, channel: Channel, address: string, source: string) =>
  write(workspaceId, channel, address, true, source);
