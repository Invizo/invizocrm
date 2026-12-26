import { createHash } from "node:crypto";
import type { Enquiry, Prisma } from "@prisma/client";
import { simpleParser } from "mailparser";
import { systemDb, workspaceDb, workspaceTx, type Tx } from "@/lib/db";
import { recordChange, type Actor } from "@/lib/history/record";
import { sendFirstAnswer } from "@/lib/intake/answer";
import { readOriginal, type Found, type Original, type Unread } from "@/lib/intake/readers";
import { enqueue } from "@/lib/queue/jobs";
import { addOutsideLead } from "@/lib/records/leads";
import { tellAdmins } from "@/lib/records/tell-admins";
import { toInternational } from "@/lib/records/values";

/**
 * Enquiries from portals. Every one is written down first and read afterwards, so a changed layout, a broken reader or
 * a crash loses nothing: what cannot be read safely waits for a person, with the original text beside it.
 */

const DAY = 86_400_000;
/** The same person about the same home within this time, by another way, is one enquiry. */
const SAME_WITHIN = 7 * DAY;
const MOST_TEXT = 200_000;
/** After this time a finished enquiry is only a copy of what the lead says. */
const KEEP = 90 * DAY;

type Incoming = {
  via: "email" | "portal";
  key: string;
  connectionId?: string;
  sender?: string | null;
  subject?: string | null;
  original: Original;
  receivedAt?: Date;
};

const hash = (value: string | Buffer) => createHash("sha256").update(value).digest("hex");

/** Writes them down. Returns how many were new. */
export async function storeEnquiries(workspaceId: string, incoming: readonly Incoming[]): Promise<number> {
  if (!incoming.length) return 0;
  const { count } = await workspaceDb(workspaceId).enquiry.createMany({
    data: incoming.map(({ original, receivedAt, ...entry }) => ({
      ...{ workspaceId, ...entry, receivedAt: receivedAt ?? new Date() },
      key: entry.key.slice(0, 300),
      original: JSON.parse(JSON.stringify(original).replaceAll("\\u0000", "")) as Prisma.InputJsonValue,
    })),
    skipDuplicates: true,
  });
  if (count) wakeIntake(workspaceId);
  return count;
}

export function wakeIntake(workspaceId: string): void {
  enqueue("intake.read", { workspaceId }, { attempts: 1 }).catch((error: unknown) =>
    console.warn("[intake] could not wake the worker", error instanceof Error ? error.message : ""),
  );
}

/** A whole email, as a mailbox or an email service hands it over. */
export async function storeMail(workspaceId: string, raw: Buffer, receivedAt = new Date()): Promise<number> {
  const mail = await simpleParser(raw, { skipImageLinks: true });
  const files = mail.attachments.map((file) => file.filename ?? "").filter(Boolean);
  const xmlFile = mail.attachments.find((file) => /xml/i.test(file.contentType) || file.filename?.toLowerCase().endsWith(".xml"));
  const sender = mail.from?.value[0]?.address?.toLowerCase() ?? null;
  return storeEnquiries(workspaceId, [
    {
      ...{ via: "email", key: `mail:${mail.messageId ?? hash(raw)}`, sender, subject: mail.subject?.slice(0, 500), receivedAt },
      original: {
        text: (mail.text ?? "").slice(0, MOST_TEXT),
        ...(mail.html && { html: mail.html.slice(0, MOST_TEXT) }),
        ...(xmlFile && { xml: xmlFile.content.toString("utf8").slice(0, MOST_TEXT) }),
        files,
      },
    },
  ]);
}

// ------------------------------------------------------------------------------------------------ Reading

/** The home a portal means: our listing number, the number of a listing source, or the address of the listing page. */
async function findHome(db: Tx, reference: string | null, text: string) {
  const select = { id: true, assignedToId: true, purpose: true, area: true, name: true } as const;
  if (reference) {
    const homes = await db.property.findMany({
      where: { listingNumber: { equals: reference, mode: "insensitive" } },
      select,
      take: 2,
    });
    if (homes.length === 1) return homes[0];
    const items = await db.listingItem.findMany({
      where: { externalId: { equals: reference, mode: "insensitive" }, propertyId: { not: null } },
      select: { property: { select } },
      take: 2,
    });
    if (!homes.length && items.length === 1) return items[0].property;
  }
  const slug = text.match(/\/homes\/([a-z0-9-]{8,90})/)?.[1];
  return slug ? db.property.findFirst({ where: { publicSlug: slug }, select }) : null;
}

const actorOf = (name: string): Actor => ({ kind: "SYSTEM", id: null, name });

/** The lead the same person already made about the same home by another way. */
async function findDouble(db: Tx, enquiry: Enquiry, found: Found, propertyId: string | null, country: string) {
  const phone = found.phone && toInternational(found.phone, country);
  const same = [...(found.email ? [{ email: found.email }] : []), ...(phone ? [{ phone }] : [])];
  if (!same.length) return null;
  const leads = await db.lead.findMany({
    where: {
      ...{ OR: same, erasedAt: null, createdAt: { gt: new Date(enquiry.receivedAt.getTime() - SAME_WITHIN) } },
      ...(propertyId && { propertyId }),
    },
    orderBy: { createdAt: "desc" },
    take: 20,
  });
  if (propertyId) {
    const others = await db.enquiry.findMany({
      where: { leadId: { in: leads.map((lead) => lead.id) }, status: "LEAD" },
      select: { leadId: true, via: true, connectionId: true },
    });
    // Two emails of one portal are two enquiries of one person; a second way is the same one again.
    return leads.find((lead) => {
      const own = others.filter((other) => other.leadId === lead.id);
      return own.some((other) => other.via !== enquiry.via || other.connectionId !== enquiry.connectionId);
    });
  }
  // Without a home of ours only the reference can say that it is the same one.
  if (!found.reference) return null;
  const others = await db.enquiry.findMany({
    where: {
      ...{ leadId: { in: leads.map((lead) => lead.id) }, status: "LEAD" },
      values: { path: ["reference"], equals: found.reference },
      NOT: { via: enquiry.via, connectionId: enquiry.connectionId },
    },
    select: { leadId: true },
  });
  return leads.find((lead) => others.some((other) => other.leadId === lead.id));
}

async function takeOne(
  db: Tx,
  workspace: { id: string; country: string },
  enquiry: Enquiry,
  found: Found,
  reader: string,
  wayName: string,
): Promise<Prisma.EnquiryUpdateInput> {
  const original = enquiry.original as Original;
  const home = await findHome(db, found.reference, `${original.text}\n${original.html ?? ""}`);
  const values = { ...found } as Prisma.InputJsonObject;
  const double = await findDouble(db, enquiry, found, home?.id ?? null, workspace.country);
  if (double) {
    await recordChange(
      db,
      workspace.id,
      actorOf(wayName),
      "updated",
      { type: "lead", id: double.id, label: double.name },
      {
        enquiryAgain: { from: double.source, to: wayName },
        ...(found.message && found.message !== double.message && { message: { from: null, to: found.message } }),
      },
    );
    return { status: "DOUBLE", reader, values, leadId: double.id, handledAt: new Date() };
  }
  const unknown = found.reference && !home ? `Reference: ${found.reference}` : null;
  const lead = await addOutsideLead(db, workspace, actorOf(wayName), {
    values: {
      ...{ name: found.name, email: found.email ?? "", phone: found.phone ?? "" },
      message: [found.message, unknown].filter(Boolean).join("\n\n").slice(0, 3000),
      wants: home?.purpose === "RENT" ? "RENT" : home ? "BUY" : null,
      source: wayName.slice(0, 60),
      ...(home?.area && { areas: [home.area] }),
    },
    ...{ propertyId: home?.id ?? null, propertyAgentId: home?.assignedToId ?? null },
  });
  await sendFirstAnswer(db, workspace.id, lead.id);
  return { status: "LEAD", reader, values, leadId: lead.id, handledAt: new Date() };
}

/** "portal.example", or the name an admin gave the connection. */
async function wayOf(db: Tx, enquiry: Enquiry): Promise<string> {
  const connection = enquiry.connectionId ? await db.portalConnection.findFirst({ where: { id: enquiry.connectionId } }) : null;
  return connection?.name ?? enquiry.sender?.split("@")[1] ?? "Email enquiry";
}

/** Reads what is waiting in one workspace. Each enquiry stands alone: one that fails does not hold up the next. */
export async function readEnquiries(workspaceId: string): Promise<void> {
  const waiting = await workspaceDb(workspaceId).enquiry.findMany({
    where: { status: "NEW" },
    select: { id: true },
    orderBy: { receivedAt: "asc" },
    take: 200,
  });
  for (const { id } of waiting) {
    let review: { subject: string } | null = null;
    try {
      review = await workspaceTx(workspaceId, (db) => readOne(db, workspaceId, id));
    } catch (error) {
      console.error("[intake] an enquiry could not be taken", error instanceof Error ? error.name : "");
      review = await setAside(workspaceId, id, "failed");
    }
    if (review)
      await tellAdmins(workspaceId, "enquiry_review", { type: "enquiry", id: "waiting", label: review.subject }, 24 * 60);
  }
  if (waiting.length === 200) wakeIntake(workspaceId);
}

async function setAside(workspaceId: string, id: string, reason: Unread) {
  const db = workspaceDb(workspaceId);
  await db.enquiry.updateMany({ where: { id, status: "NEW" }, data: { status: "REVIEW", reason } });
  const { subject, sender } = await db.enquiry.findUniqueOrThrow({ where: { id } });
  return { subject: subject ?? sender ?? "Enquiry" };
}

/** Returns what an admin is told about when the enquiry needs a person. */
async function readOne(db: Tx, workspaceId: string, id: string): Promise<{ subject: string } | null> {
  // One after the other per workspace, so the same enquiry by two ways at once is still recognised.
  await db.$queryRaw`SELECT 1 FROM pg_advisory_xact_lock(hashtext(${`intake:${workspaceId}`}))`;
  const enquiry = await db.enquiry.findFirst({ where: { id, status: "NEW" } });
  if (!enquiry) return null;
  const workspace = await db.workspace.findFirstOrThrow({ select: { id: true, country: true } });
  const way = await wayOf(db, enquiry);
  const readings = readOriginal(enquiry.original as Original);
  const people = readings.flatMap((reading) => ("found" in reading ? [reading] : []));
  const unread = readings.flatMap((reading) => ("reason" in reading ? [reading.reason] : []));
  // An address that no rule accepts goes to a person instead of being dropped from the lead.
  const accepted = (found: Found) =>
    (!found.phone || toInternational(found.phone, workspace.country)) && (!found.email || !/\.\./.test(found.email));
  if (unread.length || !people.every(({ found }) => accepted(found))) {
    const reason = unread[0] ?? "not_accepted";
    await db.enquiry.update({ where: { id }, data: { status: "REVIEW", reason, values: { ...people[0]?.found } } });
    return { subject: enquiry.subject ?? enquiry.sender ?? way };
  }
  let result: Prisma.EnquiryUpdateInput = {};
  for (const { found, reader } of people) result = await takeOne(db, workspace, enquiry, found, reader, way);
  await db.enquiry.update({ where: { id }, data: result });
  return null;
}

/** Every minute: whatever a lost job left behind. */
export async function sweepIntake(): Promise<void> {
  const waiting = await systemDb().enquiry.findMany({
    where: { status: "NEW" },
    distinct: ["workspaceId"],
    select: { workspaceId: true },
  });
  for (const { workspaceId } of waiting) await readEnquiries(workspaceId);
  const { checkIntake } = await import("@/lib/intake/connections");
  await checkIntake();
}

/** Once a day. What waits for a person stays, however old it is. */
export async function forgetEnquiries(now = new Date()): Promise<void> {
  await systemDb().enquiry.deleteMany({
    where: { status: { in: ["LEAD", "DOUBLE", "DISMISSED"] }, createdAt: { lt: new Date(now.getTime() - KEEP) } },
  });
  await systemDb().bookingLink.deleteMany({ where: { expiresAt: { lt: new Date(now.getTime() - 30 * DAY) } } });
}
