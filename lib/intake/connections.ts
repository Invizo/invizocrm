import { randomBytes } from "node:crypto";
import type { IntakeBox, PortalConnection } from "@prisma/client";
import { z } from "zod";
import type { CrmContext } from "@/lib/access/context";
import { requireSettings } from "@/lib/access/require";
import { systemDb, workspaceDb, workspaceTx } from "@/lib/db";
import { recordChange } from "@/lib/history/record";
import { invalid, notFound } from "@/lib/http/errors";
import { ANSWER_SUBJECT, ANSWER_TEXT } from "@/lib/intake/answer";
import { portalEnquiry } from "@/lib/intake/readers";
import { storeEnquiries, storeMail } from "@/lib/intake/receive";
import { inFolder, MailboxError, MOST_MAIL_BYTES, withImap, type ImapServer } from "@/lib/mailbox/imap";
import { tellAdmins } from "@/lib/records/tell-admins";
import { encrypt, readSecret, secretHint } from "@/lib/security/encrypt";
import { outsideFetch } from "@/lib/security/outside";
import { appAddress } from "@/lib/settings/address";
import { unknownFields } from "@/lib/templates/blocks";

const DAY = 86_400_000;
const POLL_EVERY = 2 * 60_000;
const MOST_AT_ONCE = 100;
const boxPurpose = (workspaceId: string) => `intake:${workspaceId}`;
const portalPurpose = (id: string) => `portal:${id}`;
const newHook = () => randomBytes(24).toString("base64url");
export const mailHook = (token: string) => appAddress(`/api/hooks/enquiries/${token}`);
export const portalHook = (token: string) => appAddress(`/api/hooks/portals/${token}`);

type By = Pick<CrmContext, "workspaceId" | "access" | "actor">;

const boxOf = (workspaceId: string): Promise<IntakeBox> =>
  workspaceDb(workspaceId).intakeBox.upsert({
    where: { workspaceId },
    create: { workspaceId, hookToken: newHook() },
    update: {},
  });

export type PortalView = {
  id: string;
  name: string;
  hook: string;
  pullUrl: string | null;
  secretHint: string | null;
  active: boolean;
  checkedAt: string | null;
  lastEnquiryAt: string | null;
  error: string | null;
};
export type IntakeView = {
  hook: string;
  mailbox: {
    host: string;
    port: number;
    security: "tls" | "starttls";
    userName: string;
    folder: string;
    checkedAt: string | null;
    error: string | null;
  } | null;
  answer: { on: boolean; subject: string; text: string };
  portals: PortalView[];
  waiting: number;
};

export async function readIntake(by: By): Promise<IntakeView> {
  requireSettings(by, "workspace");
  const db = workspaceDb(by.workspaceId);
  const box = await boxOf(by.workspaceId);
  const [portals, waiting] = await Promise.all([
    db.portalConnection.findMany({ orderBy: { name: "asc" } }),
    db.enquiry.count({ where: { status: "REVIEW" } }),
  ]);
  return {
    hook: mailHook(box.hookToken),
    mailbox: box.host
      ? {
          ...{ host: box.host, port: box.port ?? 993, security: box.security as "tls", userName: box.userName ?? "" },
          ...{ folder: box.folder, checkedAt: box.checkedAt?.toISOString() ?? null, error: box.error },
        }
      : null,
    answer: { on: box.answerOn, subject: box.answerSubject ?? ANSWER_SUBJECT, text: box.answerText ?? ANSWER_TEXT },
    portals: portals.map((portal) => {
      const secret = readSecret(portal.pullSecret, portalPurpose(portal.id));
      return {
        ...{ id: portal.id, name: portal.name, hook: portalHook(portal.hookToken), pullUrl: portal.pullUrl },
        ...{ secretHint: secret && secretHint(secret), active: portal.active, error: portal.error },
        checkedAt: portal.checkedAt?.toISOString() ?? null,
        lastEnquiryAt: portal.lastEnquiryAt?.toISOString() ?? null,
      };
    }),
    waiting,
  };
}

const settingsChange = (by: By, db: Parameters<typeof recordChange>[0], label: string, changes = {}) =>
  recordChange(db, by.workspaceId, by.actor, "settings", { type: "workspace", id: by.workspaceId, label }, changes);

export const mailboxInput = z.object({
  host: z.string().trim().min(1, "Enter the name of the mail server.").max(200),
  port: z.number().int().min(1).max(65535),
  security: z.enum(["tls", "starttls"]),
  userName: z.string().trim().min(1, "Enter the user name.").max(200),
  /** Empty keeps the stored one. */
  password: z.string().max(500).default(""),
  folder: z.string().trim().min(1).max(200).default("INBOX"),
});

/** Signs in first, so a wrong password is said here and not in the middle of the night. */
export async function saveMailbox(by: By, input: z.infer<typeof mailboxInput>): Promise<void> {
  requireSettings(by, "workspace");
  const box = await boxOf(by.workspaceId);
  // A stored password goes only to the server it was entered for.
  const same = box.host === input.host && box.userName === input.userName;
  const password = input.password || (same ? readSecret(box.password, boxPurpose(by.workspaceId)) : null);
  if (!password) throw invalid("Check the marked fields.", { password: "Enter the password." });
  const { host, port, security, userName, folder } = input;
  let start: { uidValidity: string; lastUid: number };
  try {
    start = await withImap({ host, port, security, user: userName, password }, (client) =>
      inFolder(client, folder, async () => position(client)),
    );
  } catch (error) {
    throw invalid(error instanceof MailboxError ? error.message : "The mailbox could not be opened.");
  }
  const kept = same && box.folder === folder && box.uidValidity === start.uidValidity;
  await workspaceTx(by.workspaceId, async (db) => {
    await db.intakeBox.update({
      where: { workspaceId: by.workspaceId },
      data: {
        ...{ host, port, security, userName, folder, password: encrypt(password, boxPurpose(by.workspaceId)) },
        // Old mail is not turned into leads: reading starts with what arrives from now on.
        ...(!kept && start),
        ...{ checkedAt: new Date(), error: null, failingSince: null },
      },
    });
    await settingsChange(by, db, "Enquiry mailbox", { server: { from: box.host, to: host } });
  });
}

type Client = Parameters<Parameters<typeof withImap>[1]>[0];
function position(client: Client) {
  const open = client.mailbox;
  if (!open) throw new MailboxError("access", "This folder does not exist in the mailbox.");
  return { uidValidity: String(open.uidValidity), lastUid: Math.max(0, open.uidNext - 1) };
}

export async function dropMailbox(by: By): Promise<void> {
  requireSettings(by, "workspace");
  await workspaceTx(by.workspaceId, async (db) => {
    const cleared = { host: null, port: null, security: null, userName: null, password: null, uidValidity: null, lastUid: 0 };
    await db.intakeBox.updateMany({ data: { ...cleared, checkedAt: null, error: null, failingSince: null } });
    await settingsChange(by, db, "Enquiry mailbox", { server: { from: "connected", to: null } });
  });
}

/** A new address, for when the old one got into the wrong hands. */
export async function renewHook(by: By): Promise<void> {
  requireSettings(by, "workspace");
  await boxOf(by.workspaceId);
  await workspaceTx(by.workspaceId, async (db) => {
    await db.intakeBox.updateMany({ data: { hookToken: newHook() } });
    await settingsChange(by, db, "Address for enquiries");
  });
}

const answerText = (most: number) =>
  z
    .string()
    .trim()
    .min(1, "Write a text.")
    .max(most)
    .refine((text) => !unknownFields([text]).length, "This text uses a field that does not exist.");
export const answerInput = z.object({ on: z.boolean(), subject: answerText(200), text: answerText(3000) });

export async function saveAnswer(by: By, input: z.infer<typeof answerInput>): Promise<void> {
  requireSettings(by, "workspace");
  const before = await boxOf(by.workspaceId);
  await workspaceTx(by.workspaceId, async (db) => {
    await db.intakeBox.updateMany({ data: { answerOn: input.on, answerSubject: input.subject, answerText: input.text } });
    const word = (on: boolean) => (on ? "on" : "off");
    await settingsChange(by, db, "First answer", { state: { from: word(before.answerOn), to: word(input.on) } });
  });
}

export const portalInput = z.object({
  name: z.string().trim().min(1, "Enter the name of the portal.").max(60),
  pullUrl: z.union([z.literal(""), z.url({ protocol: /^https?$/, error: "Enter a web address that starts with https://." })]),
  secret: z.string().trim().max(500).default(""),
  active: z.boolean().default(true),
});

export async function savePortal(by: By, id: string | null, input: z.infer<typeof portalInput>): Promise<{ id: string }> {
  requireSettings(by, "workspace");
  return workspaceTx(by.workspaceId, async (db) => {
    const before = id ? await db.portalConnection.findFirst({ where: { id } }) : null;
    if (id && !before) throw notFound("This portal");
    const pullUrl = input.pullUrl || null;
    // A key belongs to the address it was entered for.
    const moved = before && before.pullUrl && pullUrl && new URL(before.pullUrl).origin !== new URL(pullUrl).origin;
    if (moved && before.pullSecret && !input.secret)
      throw invalid("Check the marked fields.", { secret: "Enter the key again, because the address changed." });
    const data = { name: input.name, pullUrl, active: input.active, ...(!pullUrl && { pullSecret: null }) };
    const row = before
      ? await db.portalConnection.update({
          where: { id: before.id },
          data: {
            ...data,
            error: null,
            failingSince: null,
            ...(before.pullUrl !== pullUrl && { position: null, checkedAt: null }),
          },
        })
      : await db.portalConnection.create({ data: { ...data, workspaceId: by.workspaceId, hookToken: newHook() } });
    if (input.secret && pullUrl)
      await db.portalConnection.update({
        where: { id: row.id },
        data: { pullSecret: encrypt(input.secret, portalPurpose(row.id)) },
      });
    await settingsChange(by, db, `Portal ${input.name}`);
    return { id: row.id };
  });
}

export async function dropPortal(by: By, id: string): Promise<void> {
  requireSettings(by, "workspace");
  await workspaceTx(by.workspaceId, async (db) => {
    const found = await db.portalConnection.findFirst({ where: { id } });
    if (!found) throw notFound("This portal");
    await db.portalConnection.delete({ where: { id } });
    await settingsChange(by, db, `Portal ${found.name}`, { state: { from: "connected", to: null } });
  });
}

// ------------------------------------------------------------------------------------------------ What arrives by itself

/** A whole email from an email service. False when the address is not known. */
export async function takeMail(token: string, raw: Buffer): Promise<boolean> {
  const box = await systemDb().intakeBox.findUnique({ where: { hookToken: token }, select: { workspaceId: true } });
  if (!box) return false;
  await storeMail(box.workspaceId, raw);
  return true;
}

const entry = (connection: PortalConnection, json: unknown) => {
  const parsed = portalEnquiry.safeParse(json);
  const id = (json as { id?: unknown } | null)?.id;
  // One that does not fit the shape is stored too, and waits for a person.
  const key = typeof id === "string" || typeof id === "number" ? String(id) : JSON.stringify(json).slice(0, 250);
  const receivedAt = parsed.success && parsed.data.createdAt ? new Date(parsed.data.createdAt) : new Date();
  return {
    ...{ via: "portal" as const, connectionId: connection.id, key: `portal:${connection.id}:${key}` },
    ...{ sender: connection.name, receivedAt: receivedAt > new Date() ? new Date() : receivedAt },
    original: { text: "", json },
  };
};

export async function takePortal(token: string, json: unknown): Promise<boolean> {
  const connection = await systemDb().portalConnection.findUnique({ where: { hookToken: token } });
  if (!connection?.active) return false;
  const list = (Array.isArray(json) ? json : [json]).slice(0, MOST_AT_ONCE);
  await storeEnquiries(
    connection.workspaceId,
    list.map((one) => entry(connection, one)),
  );
  await workspaceDb(connection.workspaceId).portalConnection.updateMany({
    where: { id: connection.id },
    data: { lastEnquiryAt: new Date() },
  });
  return true;
}

/** Looks into the mailboxes and asks the portals. One that fails says so once and is tried again later. */
export async function checkIntake(now = new Date()): Promise<void> {
  const due = { OR: [{ checkedAt: null }, { checkedAt: { lt: new Date(now.getTime() - POLL_EVERY + 5000) } }] };
  const [boxes, portals] = await Promise.all([
    systemDb().intakeBox.findMany({ where: { host: { not: null }, ...due } }),
    systemDb().portalConnection.findMany({ where: { active: true, pullUrl: { not: null }, ...due } }),
  ]);
  await Promise.all([
    ...boxes.map((box) => checkMailbox(box, now).catch(() => undefined)),
    ...portals.map((portal) => checkPortal(portal, now).catch(() => undefined)),
  ]);
}

async function checkMailbox(box: IntakeBox, now: Date): Promise<void> {
  const db = workspaceDb(box.workspaceId);
  const where = { workspaceId: box.workspaceId };
  // Taken before the work, so two workers do not read the same mailbox at once.
  const { count } = await db.intakeBox.updateMany({ where: { ...where, checkedAt: box.checkedAt }, data: { checkedAt: now } });
  if (!count) return;
  const password = readSecret(box.password, boxPurpose(box.workspaceId));
  try {
    if (!password) throw new MailboxError("access", "The stored password cannot be read any more. Enter it again.");
    const server = { host: box.host, port: box.port, security: box.security, user: box.userName, password } as ImapServer;
    const lastUid = await withImap(server, (client) =>
      inFolder(client, box.folder, async () => {
        const { uidValidity } = position(client);
        const renumbered = uidValidity !== box.uidValidity;
        // The server gave all mails new numbers: look back to the last good check. What is known is not stored twice.
        const since = new Date((box.failingSince ?? box.checkedAt ?? now).getTime() - DAY);
        const found = await client.search(renumbered ? { since } : { uid: `${box.lastUid + 1}:*` }, { uid: true });
        const uids = (found || []).filter((uid) => renumbered || uid > box.lastUid).sort((a, b) => a - b);
        let last = renumbered ? 0 : box.lastUid;
        for (const uid of uids.slice(0, MOST_AT_ONCE)) {
          const mail = await client.fetchOne(
            String(uid),
            { source: { maxLength: MOST_MAIL_BYTES }, internalDate: true },
            { uid: true },
          );
          if (mail && mail.source) await storeMail(box.workspaceId, mail.source, new Date(mail.internalDate ?? now));
          last = uid;
          // Kept after each mail: a break in the middle continues where it stopped.
          await db.intakeBox.updateMany({ where, data: { lastUid: last, uidValidity } });
        }
        return last;
      }),
    );
    await db.intakeBox.updateMany({ where, data: { lastUid, error: null, failingSince: null } });
  } catch (error) {
    const said = error instanceof MailboxError ? error.message : "The mailbox could not be read.";
    await db.intakeBox.updateMany({ where, data: { error: said, failingSince: box.failingSince ?? now } });
    await tellWhenLasting(box, { type: "intake", id: "mailbox", label: "Enquiry mailbox" }, said, now);
  }
}

/** A short break heals by itself and is not worth a message. */
async function tellWhenLasting(
  row: { workspaceId: string; failingSince: Date | null },
  about: { type: string; id: string; label: string },
  said: string,
  now: Date,
) {
  if (!row.failingSince || now.getTime() - row.failingSince.getTime() < 10 * 60_000) return;
  await tellAdmins(row.workspaceId, "connection_failed", { ...about, label: `${about.label}. ${said}` }, 24 * 60);
}

const pulled = z.object({ enquiries: z.array(z.unknown()).max(1000), next: z.union([z.string(), z.number()]).nullish() });

async function checkPortal(portal: PortalConnection, now: Date): Promise<void> {
  const db = workspaceDb(portal.workspaceId);
  const where = { id: portal.id };
  const { count } = await db.portalConnection.updateMany({
    where: { ...where, checkedAt: portal.checkedAt },
    data: { checkedAt: now },
  });
  if (!count) return;
  try {
    const url = new URL(portal.pullUrl!);
    if (portal.position) url.searchParams.set("after", portal.position);
    const secret = readSecret(portal.pullSecret, portalPurpose(portal.id));
    const answer = await outsideFetch(url, {
      headers: { accept: "application/json", ...(secret && { authorization: `Bearer ${secret}` }) },
    });
    if (answer.status === 401 || answer.status === 403) throw new MailboxError("access", "The portal refuses the key.");
    if (!answer.ok) throw new MailboxError("busy", `The portal answered with an error (${answer.status}).`);
    const parsed = pulled.safeParse(await answer.json().catch(() => null));
    if (!parsed.success) throw new MailboxError("access", "The portal's answer is not in the expected form.");
    const { enquiries, next } = parsed.data;
    const stored = await storeEnquiries(
      portal.workspaceId,
      enquiries.map((one) => entry(portal, one)),
    );
    // Moved on only after everything is written down.
    await db.portalConnection.updateMany({
      where,
      data: {
        ...{ error: null, failingSince: null, ...(next != null && { position: String(next).slice(0, 500) }) },
        ...(stored && { lastEnquiryAt: now }),
      },
    });
  } catch (error) {
    const said = error instanceof MailboxError ? error.message : "The portal did not answer.";
    await db.portalConnection.updateMany({ where, data: { error: said, failingSince: portal.failingSince ?? now } });
    await tellWhenLasting(portal, { type: "intake", id: portal.id, label: portal.name }, said, now);
  }
}
