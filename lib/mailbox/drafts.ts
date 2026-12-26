import type { Mailbox, MailDraft, MailMessage } from "@prisma/client";
import { z } from "zod";
import { readableWhere } from "@/lib/access/permissions";
import { workspaceDb, workspaceTx, type Tx } from "@/lib/db";
import { finishUpload, removeFiles, startUpload, UploadRefused } from "@/lib/files/upload";
import { conflict, invalid, notFound } from "@/lib/http/errors";
import { formatDateTime } from "@/lib/i18n/format";
import { escapeHtml } from "@/lib/mail/layout";
import { boxesFor, seenPeople, visibleMessage } from "@/lib/mailbox/access";
import { cleanMail } from "@/lib/mailbox/clean";
import type { MailBody } from "@/lib/mailbox/content";
import { bodyOf } from "@/lib/mailbox/read";
import { removeDraft, stopTyping } from "@/lib/mailbox/send";
import { cancelWaiting, queueMessage } from "@/lib/outbox/queue";
import { LIVE } from "@/lib/properties/rules";
import { mayContact } from "@/lib/records/consent";
import { definitionFor } from "@/lib/records/definitions";
import { findReadable, mayRead, type By } from "@/lib/records/engine";
import { MOST_HOMES, fillBlocks, fillText, usedFields, type FieldValues, type MailBlock } from "@/lib/templates/blocks";
import { readTemplate } from "@/lib/templates/store";
import { templateFacts } from "@/lib/templates/values";

type Deps = Parameters<typeof bodyOf>[1];

/** How long a message can be taken back after "Send". */
export const UNDO_SECONDS = 10;
const MOST_RECIPIENTS = 50;
const MOST_FILES = 20;
/** What most mail services accept, before the files are packed for the way. */
const MOST_BYTES = 18 * 1024 * 1024;
/** A longer layout is quoted as plain text. */
const MOST_QUOTED = 300_000;

const DRAFT_FILE = "mailDraft";

// ------------------------------------------------------------------------------------------------ Reading

export type DraftFile = { id: string; name: string; size: number; state: "checking" | "ready" | "refused" };
export type DraftView = {
  id: string;
  mailbox: { id: string; name: string; address: string; shared: boolean };
  mode: "new" | "reply" | "forward";
  to: string[];
  cc: string[];
  subject: string;
  body: string;
  homes: { id: string; name: string }[];
  files: DraftFile[];
  answers: { id: string; from: string; at: string } | null;
  /** "waiting": handed over and not sent yet. */
  state: "draft" | "waiting";
  sendAt: string | null;
  error: string | null;
  updatedAt: string;
};

const mineOnly = (by: By) => ({ userId: by.access.userId, sentAt: null });

async function draftOf(db: Tx, by: By, id: string): Promise<{ draft: MailDraft; box: Mailbox }> {
  const draft = await db.mailDraft.findFirst({ where: { id, ...mineOnly(by) } });
  const box = draft && (await boxesFor(db, by.access)).mine.find((one) => one.id === draft.mailboxId);
  if (!draft || !box) throw notFound("Draft");
  return { draft, box };
}
async function openDraft(db: Tx, by: By, id: string) {
  const found = await draftOf(db, by, id);
  if (found.draft.outboxId) throw conflict("waiting", "This email is on its way. Take it back first to change it.");
  return found;
}

const fileState = (status: string): DraftFile["state"] =>
  status === "READY" ? "ready" : status === "REJECTED" ? "refused" : "checking";

async function viewOf(db: Tx, by: By, draft: MailDraft, box: Mailbox): Promise<DraftView> {
  const [homes, files, answers] = await Promise.all([
    db.property.findMany({
      where: { AND: [{ id: { in: draft.propertyIds } }, readableWhere(by.access, "property")] },
      select: { id: true, name: true },
    }),
    db.file.findMany({ where: { recordType: DRAFT_FILE, recordId: draft.id }, orderBy: { createdAt: "asc" } }),
    draft.answersId ? db.mailMessage.findFirst({ where: { id: draft.answersId, mailboxId: box.id } }) : null,
  ]);
  return {
    id: draft.id,
    mailbox: { id: box.id, name: box.name, address: box.address, shared: !box.ownerId },
    mode: draft.forward ? "forward" : draft.answersId ? "reply" : "new",
    ...{ to: draft.toAddresses, cc: draft.ccAddresses, subject: draft.subject, body: draft.body, homes },
    files: files.map((file) => ({ id: file.id, name: file.name, size: file.size, state: fileState(file.status) })),
    answers: answers && { id: answers.id, from: answers.fromName || answers.fromAddress, at: answers.sentAt.toISOString() },
    state: draft.outboxId ? "waiting" : "draft",
    ...{ sendAt: draft.sendAt?.toISOString() ?? null, error: draft.error, updatedAt: draft.updatedAt.toISOString() },
  };
}

export const readDraft = (by: By, id: string): Promise<DraftView> =>
  workspaceTx(by.workspaceId, async (db) => {
    const { draft, box } = await draftOf(db, by, id);
    return viewOf(db, by, draft, box);
  });

/** What this person has begun, and what waits for its time. */
export const listDrafts = (by: By): Promise<{ drafts: DraftView[] }> =>
  workspaceTx(by.workspaceId, async (db) => {
    const { mine } = await boxesFor(db, by.access);
    const drafts = await db.mailDraft.findMany({
      where: { ...mineOnly(by), mailboxId: { in: mine.map((box) => box.id) } },
      orderBy: { updatedAt: "desc" },
      take: 100,
    });
    const views: DraftView[] = [];
    for (const draft of drafts)
      views.push(
        await viewOf(
          db,
          by,
          draft,
          mine.find((box) => box.id === draft.mailboxId)!,
        ),
      );
    return { drafts: views };
  });

// ------------------------------------------------------------------------------------------------ Beginning

export const newDraft = z.object({
  mode: z.enum(["new", "reply", "all", "forward"]).default("new"),
  /** For a new message: the mailbox it goes out from. */
  mailboxId: z.string().optional(),
  /** For an answer: the message it belongs to. */
  messageId: z.string().optional(),
  record: z.object({ type: z.enum(["lead", "contact"]), id: z.string() }).optional(),
});

const prefixed = (subject: string, forward: boolean) => {
  const kept = subject.replace(/^(?:\s*(?:re|fwd?|aw|wg|rv|tr|sv|vs)\s*(?:\[\d+\])?:)+\s*/i, "").trim();
  return `${forward ? "Fwd" : "Re"}: ${kept}`.slice(0, 300);
};

async function markTyping(db: Tx, by: By, box: Mailbox, message: Pick<MailMessage, "threadKey">): Promise<void> {
  if (box.ownerId) return;
  const where = { mailboxId: box.id, threadKey: message.threadKey };
  const data = { typingById: by.access.userId, typingAt: new Date() };
  await db.mailThread.upsert({
    where: { mailboxId_threadKey: where },
    create: { workspaceId: by.workspaceId, ...where, ...data },
    update: data,
  });
}

export const createDraft = (by: By, input: z.infer<typeof newDraft>): Promise<DraftView> =>
  workspaceTx(by.workspaceId, async (db) => {
    const { workspaceId } = by;
    const { userId } = by.access;
    if (input.mode === "new") {
      const { mine } = await boxesFor(db, by.access);
      const box = input.mailboxId ? mine.find((one) => one.id === input.mailboxId) : mine.find((one) => one.ownerId);
      if (!box) throw notFound("Mailbox");
      let to: string[] = [];
      if (input.record) {
        const definition = definitionFor(input.record.type)!;
        const row = await findReadable(db, by.access, definition, input.record.id);
        const lead = definition.type === "lead";
        const email = lead ? (row.email as string | null) : (row.emails as string[])[0];
        if (email && mayRead(by.access, definition, lead ? "email" : "emails")) to = [email];
      }
      const draft = await db.mailDraft.create({
        data: {
          ...{ workspaceId, userId, mailboxId: box.id, toAddresses: to, body: signed(box) },
          ...{ recordType: input.record?.type, recordId: input.record?.id },
        },
      });
      return viewOf(db, by, draft, box);
    }
    const found = input.messageId ? await visibleMessage(db, by, input.messageId) : null;
    if (!found?.reads) throw notFound("Message");
    const { message, box } = found;
    const forward = input.mode === "forward";
    await markTyping(db, by, box, message);
    const begun = await db.mailDraft.findFirst({
      where: { ...mineOnly(by), answersId: message.id, forward, outboxId: null },
      orderBy: { updatedAt: "desc" },
    });
    if (begun) return viewOf(db, by, begun, box);
    const own = (address: string) => address !== box.address;
    const main = message.incoming ? [message.replyTo ?? message.fromAddress] : message.toAddresses;
    const others = [...message.toAddresses, ...message.ccAddresses].filter((one) => own(one) && !main.includes(one));
    const draft = await db.mailDraft.create({
      data: {
        ...{ workspaceId, userId, mailboxId: box.id, answersId: message.id, forward },
        toAddresses: forward ? [] : main,
        ccAddresses: input.mode === "all" ? [...new Set(others)] : [],
        ...{ subject: prefixed(message.subject, forward), body: signed(box) },
      },
    });
    return viewOf(db, by, draft, box);
  });

const signed = (box: Mailbox) => (box.signature.trim() ? `\n\n${box.signature.trim()}` : "");

// ------------------------------------------------------------------------------------------------ Writing

const address = z.string().trim().toLowerCase().pipe(z.email("Enter a complete email address.").max(320));
export const draftChange = z
  .object({
    to: z.array(address).max(MOST_RECIPIENTS),
    cc: z.array(address).max(MOST_RECIPIENTS),
    subject: z.string().max(300),
    body: z.string().max(100_000),
    propertyIds: z.array(z.string()).max(MOST_HOMES),
  })
  .partial();

export const changeDraft = (by: By, id: string, input: z.infer<typeof draftChange>): Promise<DraftView> =>
  workspaceTx(by.workspaceId, async (db) => {
    const { draft, box } = await openDraft(db, by, id);
    if (input.propertyIds) await homesOf(db, by, input.propertyIds);
    const { to, cc, ...rest } = input;
    const saved = await db.mailDraft.update({
      where: { id: draft.id },
      data: { ...rest, ...(to && { toAddresses: [...new Set(to)] }), ...(cc && { ccAddresses: [...new Set(cc)] }) },
    });
    const answered = draft.answersId && (await db.mailMessage.findFirst({ where: { id: draft.answersId } }));
    if (answered) await markTyping(db, by, box, answered);
    return viewOf(db, by, saved, box);
  });

/** Only homes this person may see and that are on offer now. */
async function homesOf(db: Tx, by: By, ids: string[]): Promise<void> {
  const found = await db.property.count({
    where: { AND: [{ id: { in: ids }, status: { in: [...LIVE] } }, readableWhere(by.access, "property")] },
  });
  if (found !== new Set(ids).size) throw conflict("not_live", "One of the homes is no longer available.");
}

/** Puts a template in front of what is there, filled with the values of the person the email is about. */
export const fillDraft = (by: By, id: string, templateId: string): Promise<DraftView> =>
  workspaceTx(by.workspaceId, async (db) => {
    const { draft, box } = await openDraft(db, by, id);
    const template = await readTemplate(by, templateId, ["EMAIL"]);
    const subject = await aboutWhom(db, by, draft);
    const facts = subject && (await templateFacts(db, subject, by.access.userId));
    const values: FieldValues = facts?.values ?? {};
    if (facts && subject) {
      const definition = definitionFor(subject.type)!;
      const lead = subject.type === "lead";
      if (!mayRead(by.access, definition, lead ? "email" : "emails")) values["contact.email"] = null;
      if (!mayRead(by.access, definition, lead ? "phone" : "phones")) values["contact.phone"] = null;
    }
    const blocks = fillBlocks(template.blocks, values);
    const words = blocks.flatMap((block): string[] => {
      if (block.type === "button") return [`${block.label}: ${block.url}`];
      return "text" in block ? [block.text] : [];
    });
    const wanted = blocks.flatMap((block) =>
      block.type !== "homes" ? [] : block.ids.length ? block.ids : facts?.propertyId ? [facts.propertyId] : [],
    );
    const homes = await db.property.findMany({
      where: { AND: [{ id: { in: wanted }, status: { in: [...LIVE] } }, readableWhere(by.access, "property")] },
      select: { id: true },
    });
    const saved = await db.mailDraft.update({
      where: { id: draft.id },
      data: {
        body: `${words.join("\n\n")}${draft.body.trim() ? `\n\n${draft.body.trim()}` : ""}`.slice(0, 100_000),
        ...(!draft.subject.trim() && { subject: fillText(template.subject ?? "", values).slice(0, 300) }),
        propertyIds: [...new Set([...draft.propertyIds, ...homes.map((home) => home.id)])].slice(0, MOST_HOMES),
      },
    });
    return viewOf(db, by, saved, box);
  });

/** The lead or contact a draft is about: the one it was begun from, or the one linked to the message it answers. */
async function aboutWhom(db: Tx, by: By, draft: MailDraft): Promise<{ type: "lead" | "contact"; id: string } | null> {
  const answered = draft.answersId ? await db.mailMessage.findFirst({ where: { id: draft.answersId } }) : null;
  const refs = draft.recordType && draft.recordId ? [`${draft.recordType}:${draft.recordId}`] : (answered?.people ?? []);
  const people = [...(await seenPeople(db, by.access, refs)).values()];
  const person = people.find((one) => one.type === "contact") ?? people.find((one) => one.type === "lead");
  if (!person || person.type === "company") return null;
  await findReadable(db, by.access, definitionFor(person.type)!, person.id);
  return { type: person.type, id: person.id };
}

export const deleteDraft = async (by: By, id: string): Promise<void> => {
  await workspaceTx(by.workspaceId, (db) => openDraft(db, by, id));
  await removeDraft(by.workspaceId, id);
};

// ------------------------------------------------------------------------------------------------ Files

export const draftUpload = z.object({ name: z.string().min(1).max(255), size: z.number().int().positive() });

export async function addDraftFile(by: By, id: string, { name, size }: z.infer<typeof draftUpload>) {
  const { workspaceId } = by;
  await workspaceTx(workspaceId, async (db) => {
    await openDraft(db, by, id);
    const files = await db.file.findMany({ where: { recordType: DRAFT_FILE, recordId: id }, select: { size: true } });
    if (files.length >= MOST_FILES) throw invalid(`An email can carry ${MOST_FILES} files.`);
    if (files.reduce((sum, file) => sum + file.size, size) > MOST_BYTES)
      throw invalid("The files of one email can be 18 MB together. Send a link instead.");
  });
  try {
    const started = await startUpload({
      ...{ workspaceId, userId: by.access.userId, visibility: "PRIVATE", name, size },
      ...{ recordType: DRAFT_FILE, recordId: id },
    });
    return { id: started.file.id, uploadUrl: started.uploadUrl };
  } catch (error) {
    if (error instanceof UploadRefused) throw invalid("This file is too large.");
    throw error;
  }
}

async function draftFile(by: By, id: string, fileId: string): Promise<void> {
  await workspaceTx(by.workspaceId, async (db) => {
    await openDraft(db, by, id);
    if (!(await db.file.count({ where: { id: fileId, recordType: DRAFT_FILE, recordId: id } }))) throw notFound("File");
  });
}
export async function finishDraftFile(by: By, id: string, fileId: string): Promise<void> {
  await draftFile(by, id, fileId);
  try {
    await finishUpload(by.workspaceId, fileId);
  } catch (error) {
    if (error instanceof UploadRefused) throw conflict("missing", "The file did not arrive. Try again.");
    throw error;
  }
}
export async function removeDraftFile(by: By, id: string, fileId: string): Promise<void> {
  await draftFile(by, id, fileId);
  await removeFiles(by.workspaceId, [fileId]);
}

// ------------------------------------------------------------------------------------------------ Sending

export const sendInput = z.object({ sendAt: z.iso.datetime({ offset: true }).nullish() });

type Quote = { html: string; text: string };
/** What the email answers or passes on, below what was written. */
function quoteOf(message: MailMessage, body: MailBody, forward: boolean, timeZone: string): Quote {
  const from = message.fromName ? `${message.fromName} <${message.fromAddress}>` : message.fromAddress;
  const at = formatDateTime("en", message.sentAt, { dateStyle: "medium", timeStyle: "short", timeZone });
  const head = forward
    ? [
        "Forwarded message",
        `From: ${from}`,
        `Date: ${at}`,
        `Subject: ${message.subject}`,
        `To: ${message.toAddresses.join(", ")}`,
      ]
    : [`On ${at}, ${from} wrote:`];
  const lines = body.text.split("\n");
  const layout = body.html && body.html.length <= MOST_QUOTED ? cleanMail(body.html, { images: true }).html : null;
  const inside = layout ?? lines.map(escapeHtml).join("<br>");
  const frame = forward ? "" : ' style="margin:0 0 0 8px;padding-left:12px;border-left:2px solid #D4D4D8"';
  return {
    html: `<p style="margin:24px 0 8px;font-size:14px;color:#52525B">${head.map(escapeHtml).join("<br>")}</p><blockquote${frame || ' style="margin:0"'}>${inside}</blockquote>`,
    text: [...head, ...(forward ? ["", ...lines] : lines.map((line) => `> ${line}`))].join("\n"),
  };
}

/** Hands a draft to the outbox. For a few seconds, or until its time, it can be taken back. */
export async function sendDraft(
  by: By,
  id: string,
  { sendAt }: z.infer<typeof sendInput>,
  deps: Deps = {},
): Promise<{ sendAt: string; undoSeconds: number }> {
  const { workspaceId } = by;
  const later = sendAt ? new Date(sendAt) : null;
  if (later && (later.getTime() < Date.now() + 60_000 || later.getTime() > Date.now() + 366 * 86_400_000))
    throw invalid("Choose a time that is still to come.", { sendAt: "Choose a time that is still to come." });

  const start = workspaceDb(workspaceId);
  const { draft: before, box: from } = await workspaceTx(workspaceId, (db) => openDraft(db, by, id));
  const account = await start.outsideAccount.findFirst({ where: { id: from.accountId } });
  if (!account?.mail || account.brokenAt)
    throw conflict("not_connected", "This mailbox is not connected. Connect it again in the settings, your draft stays here.");
  const answered = before.answersId
    ? await start.mailMessage.findFirst({ where: { id: before.answersId, mailboxId: before.mailboxId } })
    : null;
  if (before.forward && !answered) throw conflict("gone", "The message you pass on is not here any more.");
  // Read outside the transaction, because it may have to come from the mailbox itself.
  const original = answered && (await bodyOf({ message: answered, box: from, account }, deps));

  return workspaceTx(workspaceId, async (db) => {
    const { draft, box } = await openDraft(db, by, id);
    const recipients = [...new Set([...draft.toAddresses, ...draft.ccAddresses])];
    if (!draft.toAddresses.length) throw invalid("Enter who gets this email.", { to: "Enter who gets this email." });
    if (!draft.subject.trim()) throw invalid("Enter a subject.", { subject: "Enter a subject." });
    const body = draft.body.trim();
    const missing = usedFields([draft.subject, body]);
    if (missing.length)
      throw invalid(`Fill in what is missing first: ${missing.join(", ")}.`, { body: "Fill in what is missing." });
    await homesOf(db, by, draft.propertyIds);
    const files = await db.file.findMany({ where: { recordType: DRAFT_FILE, recordId: id }, orderBy: { createdAt: "asc" } });
    if (files.some((file) => fileState(file.status) !== "ready"))
      throw conflict("files", "A file is still being checked or was refused. Wait a moment or take it out.");
    if (!body && !draft.propertyIds.length && !files.length && !draft.forward)
      throw invalid("Write something first.", { body: "Write something first." });

    const thread = answered
      ? await db.mailMessage.findMany({
          where: { mailboxId: box.id, threadKey: answered.threadKey, sentAt: { lte: answered.sentAt } },
          orderBy: { sentAt: "asc" },
          select: { messageId: true, fromAddress: true, replyTo: true, incoming: true },
        })
      : [];
    // Whoever wrote in this conversation may be answered. Everybody else must not have said no to emails.
    const wrote = new Set(
      draft.forward ? [] : thread.flatMap((one) => (one.incoming ? [one.fromAddress, one.replyTo ?? one.fromAddress] : [])),
    );
    const asked = recipients.filter((one) => !wrote.has(one));
    for (const one of asked)
      if (!(await mayContact(db, "EMAIL", one))) throw conflict("no_consent", `${one} does not want emails.`);

    const { timeZone } = await db.workspace.findFirstOrThrow({ select: { timeZone: true } });
    const chain = thread.flatMap((one) => one.messageId ?? []).slice(-20);
    const blocks: MailBlock[] = [
      ...(body ? [{ type: "text" as const, text: body }] : []),
      ...(draft.propertyIds.length ? [{ type: "homes" as const, ids: draft.propertyIds }] : []),
    ];
    const [first] = asked.length ? asked : draft.toAddresses;
    const outboxId = await queueMessage(db, workspaceId, {
      ...{ purpose: "letter", by: by.actor, to: first, subject: draft.subject.trim(), mailboxId: box.id },
      ...{ personal: asked.length > 0, sendAfter: later ?? new Date(Date.now() + UNDO_SECONDS * 1000) },
      ...(draft.recordType && draft.recordId && { record: { type: draft.recordType, id: draft.recordId } }),
      content: {
        ...{ kind: "blocks", blocks, footer: "", asked },
        letter: { quote: answered && original ? quoteOf(answered, original, draft.forward, timeZone) : undefined },
        toAll: draft.toAddresses,
        cc: draft.ccAddresses,
        files: files.map((file) => ({
          fileId: file.id,
          filename: file.name,
          contentType: file.mime ?? "application/octet-stream",
        })),
        ...(answered && !draft.forward && { threadKey: answered.threadKey }),
        ...(answered &&
          !draft.forward &&
          chain.length > 0 && { headers: { "In-Reply-To": chain.at(-1)!, References: chain.join(" ") } }),
        ...(draft.forward && { passOn: answered!.outsideId }),
      },
    });
    const kept = await db.mailDraft.updateMany({ where: { id, outboxId: null }, data: { outboxId, sendAt: later, error: null } });
    if (!kept.count) throw conflict("waiting", "This email is already on its way.");
    if (answered) {
      await stopTyping(db, draft);
      if (!box.ownerId && !draft.forward) await answersNow(db, by, box, answered.threadKey);
    }
    return { sendAt: (later ?? new Date(Date.now() + UNDO_SECONDS * 1000)).toISOString(), undoSeconds: UNDO_SECONDS };
  });
}

/** Whoever answers first in a shared mailbox is the one who looks after the conversation. */
async function answersNow(db: Tx, by: By, box: Mailbox, threadKey: string): Promise<void> {
  await db.mailThread.updateMany({
    where: { mailboxId: box.id, threadKey, assignedToId: null },
    data: { assignedToId: by.access.userId },
  });
}

/** Takes an email back that has not gone out yet. */
export const undoSend = (by: By, id: string): Promise<DraftView> =>
  workspaceTx(by.workspaceId, async (db) => {
    const found = await db.mailDraft.findFirst({ where: { id, ...mineOnly(by) } });
    if (!found) throw conflict("sent", "This email was already sent.");
    const { draft, box } = await draftOf(db, by, id);
    if (draft.outboxId && !(await cancelWaiting(db, { id: draft.outboxId })))
      throw conflict("sent", "This email was already sent.");
    const saved = await db.mailDraft.update({ where: { id }, data: { outboxId: null, sendAt: null } });
    return viewOf(db, by, saved, box);
  });
