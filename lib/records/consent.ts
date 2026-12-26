import type { ConsentChannel } from "@prisma/client";
import { z } from "zod";
import { workspaceTx, type Tx } from "@/lib/db";
import { may } from "@/lib/access/permissions";
import { recordChange } from "@/lib/history/record";
import { ApiError, forbidden } from "@/lib/http/errors";
import type { Mail } from "@/lib/mail/types";
import { queueMail, queueMessage, type Content, type Draft } from "@/lib/outbox/queue";
import { subjectsOf } from "@/lib/records/attached";
import type { RecordDefinition } from "@/lib/records/definitions";
import { factsOf, findReadable, type By, type Row } from "@/lib/records/engine";

/** Consent for text messages is not consent for WhatsApp: each is asked for and withdrawn on its own. */
export const CHANNELS = ["EMAIL", "CALL", "AI_CALL", "TEXT", "WHATSAPP"] as const satisfies readonly ConsentChannel[];

export type ConsentState = {
  channel: ConsentChannel;
  /** Null: nobody has asked yet. */
  allowed: boolean | null;
  source: string | null;
  wording: string | null;
  by: string | null;
  at: string | null;
  /** The service said so: the address or number does not exist, or the person marked an email as spam. */
  problem: "bounced" | "complaint" | "undeliverable" | null;
};

export const consentInput = z.object({
  channel: z.enum(CHANNELS),
  allowed: z.boolean(),
  source: z.string().trim().min(1, "Say where this came from.").max(200),
  wording: z.string().trim().max(2000).nullish(),
});

const addressesOf = (row: Row, channel: ConsentChannel): string[] =>
  (channel === "EMAIL"
    ? [row.email, ...((row.emails as string[] | undefined) ?? [])]
    : [row.phone, ...((row.phones as string[] | undefined) ?? [])]
  ).filter((value): value is string => typeof value === "string" && value !== "");

/** Someone who does not want calls gets none from a machine either. */
export const covers = (channel: ConsentChannel): ConsentChannel[] => (channel === "CALL" ? ["CALL", "AI_CALL"] : [channel]);

export async function consentOf(by: By, definition: RecordDefinition, id: string): Promise<ConsentState[]> {
  return workspaceTx(by.workspaceId, async (db) => {
    const row = await findReadable(db, by.access, definition, id);
    const entries = await db.consent.findMany({
      where: { OR: await subjectsOf(db, definition, row) },
      orderBy: [{ createdAt: "desc" }, { id: "desc" }],
    });
    const blocked = await db.blockedAddress.findMany({
      where: { value: { in: [...addressesOf(row, "EMAIL"), ...addressesOf(row, "CALL")] } },
    });
    const problemOf = (channel: ConsentChannel) =>
      (["complaint", "bounced", "undeliverable"] as const).find((reason) =>
        blocked.some((entry) => entry.channel === channel && entry.reason === reason),
      ) ?? null;
    return CHANNELS.map((channel) => {
      const last = entries.find(
        (entry) => covers(entry.channel).includes(channel) && (entry.channel === channel || !entry.allowed),
      );
      return {
        channel,
        // A block counts even when it was asked for on another record with the same number.
        allowed: blocked.some((entry) => entry.channel === channel) ? false : (last?.allowed ?? null),
        source: last?.source ?? null,
        wording: last?.wording ?? null,
        by: last?.byName ?? null,
        at: last?.createdAt.toISOString() ?? null,
        problem: problemOf(channel),
      };
    });
  });
}

/** Writes consent or its withdrawal inside the caller's transaction, so what follows already sees it. */
export async function writeConsent(
  db: Tx,
  by: Pick<By, "workspaceId" | "actor">,
  definition: RecordDefinition,
  row: Row,
  input: z.infer<typeof consentInput>,
): Promise<void> {
  const { channel, allowed, source, wording } = input;
  const { workspaceId } = by;
  await db.consent.create({
    data: {
      workspaceId,
      recordType: definition.type,
      recordId: row.id,
      channel,
      allowed,
      source,
      wording: wording || null,
      byName: by.actor.name,
    },
  });
  const values = addressesOf(row, channel);
  if (allowed) await db.blockedAddress.deleteMany({ where: { channel, value: { in: values } } });
  else
    await db.blockedAddress.createMany({
      data: covers(channel).flatMap((entry) => values.map((value) => ({ workspaceId, channel: entry, value }))),
      skipDuplicates: true,
    });
  await recordChange(
    db,
    workspaceId,
    by.actor,
    "updated",
    { type: definition.type, id: row.id, label: row.name },
    { [`consent_${channel.toLowerCase()}`]: { from: null, to: allowed ? "allowed" : "not allowed" } },
  );
}

export async function setConsent(
  by: By,
  definition: RecordDefinition,
  id: string,
  input: z.infer<typeof consentInput>,
): Promise<void> {
  await workspaceTx(by.workspaceId, async (db) => {
    const row = await findReadable(db, by.access, definition, id);
    if (!may(by.access, definition.type, "edit", factsOf(row))) throw forbidden();
    await writeConsent(db, by, definition, row, input);
  });
}

/**
 * Whether this address may be contacted now, whichever record it is on. Automated calls need consent that was given;
 * the other channels are open until someone objects.
 */
export async function mayContact(db: Tx, channel: ConsentChannel, address: string): Promise<boolean> {
  const value = channel === "EMAIL" ? address.trim().toLowerCase() : address;
  if (await db.blockedAddress.findFirst({ where: { channel, value } })) return false;
  if (channel !== "AI_CALL") return true;
  const [leads, contacts] = await Promise.all([
    db.lead.findMany({ where: { phone: value }, select: { id: true } }),
    db.contact.findMany({ where: { phones: { has: value } }, select: { id: true } }),
  ]);
  const last = await db.consent.findFirst({
    where: { channel, recordId: { in: [...leads, ...contacts].map((row) => row.id) } },
    orderBy: [{ createdAt: "desc" }, { id: "desc" }],
  });
  return last?.allowed === true;
}

export async function assertMayContact(db: Tx, channel: ConsentChannel, address: string): Promise<void> {
  if (!(await mayContact(db, channel, address)))
    throw new ApiError(409, "no_consent", "This person does not want to be contacted this way.");
}

/**
 * Email to a lead or contact, into the outbox. Refused at once when they object now; the outbox asks again at the
 * moment of sending.
 */
export async function mailPerson(
  db: Tx,
  workspaceId: string,
  mail: Mail | { to: string; subject: string; content: Content },
  about: Omit<Draft, "to" | "subject" | "content" | "channel" | "personal">,
): Promise<string | null> {
  await assertMayContact(db, "EMAIL", mail.to);
  return "content" in mail ? queueMessage(db, workspaceId, { ...about, ...mail }) : queueMail(db, workspaceId, mail, about);
}
