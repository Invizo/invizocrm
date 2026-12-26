import type { Mailbox, OutsideAccount, Prisma } from "@prisma/client";
import type { Deps } from "@/lib/calendar/outside/providers";
import { systemDb, workspaceDb, workspaceTx, type Tx } from "@/lib/db";
import { SYSTEM_ACTOR } from "@/lib/history/record";
import { ApiError } from "@/lib/http/errors";
import { withAddress } from "@/lib/mailbox/access";
import { syncMailboxSoon, withMailbox } from "@/lib/mailbox/accounts";
import type { MailClient, MailFolder, MailHead } from "@/lib/mailbox/client";
import { readMail } from "@/lib/mailbox/content";
import { MailboxError } from "@/lib/mailbox/imap";
import { ownAddresses, participants, peopleOf, refsIn, relink } from "@/lib/mailbox/link";
import { addOutsideLead } from "@/lib/records/leads";
import { notify } from "@/lib/records/notifications";
import { tellAdmins } from "@/lib/records/tell-admins";

/**
 * Brings the messages of connected mailboxes here. Headers of every message in the chosen folders, the text only for
 * messages with somebody the CRM knows.
 */

const MINUTE = 60_000;
/** After this many the rest waits for the next run, so that one full mailbox does not hold up the others. */
const MOST_HEADS = 5000;
const MOST_TEXTS = 500;
/** A refused password that is refused only for a moment is not worth asking the person to sign in again. */
const SURE_AFTER = 10 * MINUTE;

type Connected = Mailbox & { account: OutsideAccount };

export async function syncMailbox(workspaceId: string, id: string, deps: Deps = {}, now = new Date()): Promise<void> {
  const db = workspaceDb(workspaceId);
  const box = await db.mailbox.findFirst({ where: { id }, include: { account: true } });
  if (!box || !box.account.mail || box.account.brokenAt) return;
  if (box.ownerId && !(await db.membership.count({ where: { userId: box.ownerId, deactivatedAt: null } }))) return;
  try {
    const { more, missing } = await withMailbox(box.account, deps, async (client) => {
      const read = await readFolders(client, box);
      // A little earlier than the last check, for changes that were being saved at that moment.
      const since = new Date((box.checkedAt ?? box.createdAt).getTime() - 5 * MINUTE);
      await workspaceTx(workspaceId, (tx) => relink(tx, box, since), { timeout: 60_000 });
      const texts = await readTexts(client, box);
      await makeLeads(client, box);
      return { more: read.more || texts, missing: read.missing };
    });
    await db.mailbox.updateMany({
      where: { id },
      data: {
        ...{ checkedAt: now, failingSince: null },
        error: missing.length ? `This folder is not in the mailbox any more: ${missing.join(", ")}`.slice(0, 500) : null,
        ...(!more && !box.firstSyncAt && { firstSyncAt: new Date() }),
      },
    });
    if (more) await syncMailboxSoon(workspaceId, id, 2000);
  } catch (error) {
    if (!(error instanceof MailboxError)) throw error;
    await noteProblem(box, error, now);
  }
}

async function noteProblem(box: Connected, problem: MailboxError, now: Date): Promise<void> {
  const db = workspaceDb(box.workspaceId);
  const since = box.failingSince ?? now;
  await db.mailbox.updateMany({ where: { id: box.id }, data: { error: problem.message.slice(0, 500), failingSince: since } });
  const sure = box.account.provider !== "imap" || now.getTime() - since.getTime() >= SURE_AFTER;
  if (problem.kind !== "access" || !sure) return;
  await markBroken(box, problem.message);
}

/** Stops everything for this account until the person signs in again, and says so once. */
export async function markBroken(box: Mailbox, reason: string): Promise<void> {
  const { workspaceId } = box;
  const broken = await workspaceDb(workspaceId).outsideAccount.updateMany({
    where: { id: box.accountId, brokenAt: null },
    data: { brokenAt: new Date(), brokenReason: reason.slice(0, 500) },
  });
  if (!broken.count) return;
  if (!box.ownerId)
    return tellAdmins(workspaceId, "connection_failed", { type: "mailbox", id: box.id, label: `${box.name}. ${reason}` });
  await workspaceTx(workspaceId, (db) =>
    notify(db, workspaceId, { id: null, name: "InvizoCRM" }, [box.ownerId], "connection_failed", {
      ...{ recordType: "mailbox", recordId: box.id, label: `${box.name}. ${reason}` },
    }),
  );
}

/** What was sent is always read, or an answer from here would be missing in its conversation. */
export const chosenFolders = (box: Pick<Mailbox, "folders">, all: MailFolder[]) =>
  all.filter(
    (folder) => box.folders.includes(folder.id) || folder.kind === "sent" || (!box.folders.length && folder.kind !== null),
  );

async function readFolders(client: MailClient, box: Connected): Promise<{ more: boolean; missing: string[] }> {
  const db = workspaceDb(box.workspaceId);
  const folders = chosenFolders(box, await client.folders());
  const missing = box.folders.filter((id) => !folders.some((folder) => folder.id === id));
  const positions = { ...(box.positions as Record<string, unknown>) };
  const known = async (ids: string[]) => {
    const where = { mailboxId: box.id, outsideId: { in: ids } };
    return new Set((await db.mailMessage.findMany({ where, select: { outsideId: true } })).map((one) => one.outsideId));
  };
  let count = 0;
  for (const folder of folders) {
    try {
      for await (const { heads, position } of client.changes(folder, positions[folder.id] ?? null, box.startOn, known)) {
        const wanted = heads.filter((head) => head.sentAt >= box.startOn);
        if (position !== null) positions[folder.id] = position;
        await workspaceTx(
          box.workspaceId,
          async (tx) => {
            if (wanted.length) await storeHeads(tx, box, folder, wanted);
            if (position !== null)
              await tx.mailbox.update({ where: { id: box.id }, data: { positions: positions as Prisma.InputJsonObject } });
          },
          { timeout: 60_000 },
        );
        count += heads.length;
        if (count >= MOST_HEADS) return { more: true, missing };
      }
    } catch (error) {
      if (!(error instanceof MailboxError) || error.kind !== "gone") throw error;
      missing.push(folder.name);
    }
  }
  return { more: false, missing };
}

/** The same message in two folders, or under a new number, is one message. A stranger who copies an id is not. */
const twinKey = (one: { messageId: string | null; fromAddress: string; subject: string }) =>
  one.messageId ? `${one.messageId}\n${one.fromAddress}\n${one.subject}` : null;

export async function storeHeads(db: Tx, box: Mailbox, folder: MailFolder, heads: MailHead[]): Promise<void> {
  const mailboxId = box.id;
  const ids = heads.flatMap((head) => [head.messageId ?? [], head.references].flat());
  const related = await db.mailMessage.findMany({
    where: {
      mailboxId,
      OR: [{ messageId: { in: ids } }, { threadKey: { in: heads.flatMap((head) => head.threadKey ?? []) } }],
    },
    orderBy: { sentAt: "asc" },
    select: { id: true, messageId: true, fromAddress: true, subject: true, threadKey: true, isPrivate: true },
  });
  const twins = new Map(related.map((one) => [twinKey(one), one.id]));
  const threadOf = new Map(related.map((one) => [one.messageId, one.threadKey]));
  /** By the newest message of the conversation. */
  const privateThreads = new Map(related.map((one) => [one.threadKey, one.isPrivate]));
  const own = await ownAddresses(db);
  const rowOf = (head: MailHead) => ({
    ...{ fromAddress: head.from.address, toAddresses: head.to, ccAddresses: head.cc },
  });
  const people = await peopleOf(
    db,
    heads.flatMap((head) => participants(rowOf(head))),
    own,
  );
  const rows: Prisma.MailMessageCreateManyInput[] = [];
  for (const head of [...heads].sort((a, b) => +a.sentAt - +b.sentAt)) {
    const base = { ...rowOf(head), messageId: head.messageId, subject: head.subject };
    const key = twinKey(base);
    const twin = key && twins.get(key);
    if (twin) {
      if (twin !== "new") await db.mailMessage.updateMany({ where: { id: twin }, data: { outsideId: head.outsideId } });
      continue;
    }
    const answered = [...head.references].reverse().find((id) => threadOf.has(id));
    const threadKey = (
      head.threadKey ?? (answered ? threadOf.get(answered)! : (head.references[0] ?? head.messageId ?? head.outsideId))
    ).slice(0, 500);
    if (key) twins.set(key, "new");
    if (head.messageId) threadOf.set(head.messageId, threadKey);
    const refs = refsIn(base, people);
    const incoming = !head.sent && (folder.kind === "inbox" || head.from.address !== box.address);
    const stranger = incoming && !head.automatic && !refs.length && !own.has(head.from.address);
    rows.push({
      ...base,
      ...{ workspaceId: box.workspaceId, mailboxId, outsideId: head.outsideId, threadKey, incoming },
      ...{
        fromName: head.from.name,
        replyTo: head.replyTo === head.from.address ? null : head.replyTo,
        sentAt: head.sentAt,
        seen: head.seen,
        people: refs,
      },
      isPrivate: privateThreads.get(threadKey) ?? false,
      wantsLead: box.makeLeads && stranger && head.sentAt > box.createdAt,
    });
  }
  await db.mailMessage.createMany({ data: rows, skipDuplicates: true });
  // An answer from outside opens a conversation again that a colleague had marked as done.
  const answeredKeys = rows.filter((row) => row.incoming).map((row) => row.threadKey);
  if (box.ownerId === null && answeredKeys.length)
    await db.mailThread.updateMany({ where: { mailboxId, threadKey: { in: answeredKeys } }, data: { doneAt: null } });
}

/** The text of messages with somebody the CRM knows. True when there is more to read. */
async function readTexts(client: MailClient, box: Mailbox): Promise<boolean> {
  const db = workspaceDb(box.workspaceId);
  const open = await db.mailMessage.findMany({
    where: { mailboxId: box.id, people: { isEmpty: false }, text: null },
    orderBy: { sentAt: "desc" },
    take: MOST_TEXTS,
    select: { id: true, outsideId: true },
  });
  for (const { id, outsideId } of open) {
    let data: Prisma.MailMessageUpdateManyMutationInput;
    try {
      const { text, html, files, snippet } = await readMail(await client.raw(outsideId));
      data = { text, html, files, snippet };
    } catch (error) {
      // It was deleted or moved out of the chosen folders in the meantime. What is known about it stays.
      if (!(error instanceof MailboxError) || error.kind !== "gone") throw error;
      data = { text: "" };
    }
    await db.mailMessage.updateMany({ where: { id, people: { isEmpty: false } }, data });
  }
  return open.length === MOST_TEXTS;
}

/** New senders in a shared mailbox become leads, once each. */
async function makeLeads(client: MailClient, box: Mailbox): Promise<void> {
  const db = workspaceDb(box.workspaceId);
  const where = { mailboxId: box.id, wantsLead: true };
  if (!box.makeLeads) return void (await db.mailMessage.updateMany({ where, data: { wantsLead: false } }));
  const waiting = await db.mailMessage.findMany({ where, orderBy: { sentAt: "asc" }, take: 100 });
  for (const message of waiting) {
    let body = null;
    try {
      body = await readMail(await client.raw(message.outsideId));
    } catch (error) {
      if (!(error instanceof MailboxError) || error.kind !== "gone") throw error;
    }
    const from = message.fromAddress;
    await workspaceTx(box.workspaceId, async (tx) => {
      const { count } = await tx.mailMessage.updateMany({
        where: { id: message.id, wantsLead: true },
        data: { wantsLead: false },
      });
      const known = (await peopleOf(tx, [from], new Set())).get(from);
      // Somebody the office wrote to first is answering, not asking for the first time.
      const wroteFirst = {
        ...{ mailboxId: box.id, incoming: false, sentAt: { lt: message.sentAt } },
        toAddresses: { has: from },
      };
      if (!count || known || (await tx.mailMessage.count({ where: wroteFirst }))) return;
      const workspace = await tx.workspace.findFirstOrThrow({ select: { id: true, country: true } });
      try {
        const lead = await addOutsideLead(tx, workspace, SYSTEM_ACTOR, {
          values: {
            ...{ name: (message.fromName ?? from).slice(0, 100), email: from },
            message: [message.subject, body?.text].filter(Boolean).join("\n\n").slice(0, 2000),
            source: "email",
          },
        });
        await tx.mailMessage.updateMany({
          where: { AND: [{ mailboxId: box.id }, withAddress([from])] },
          data: { people: { push: `lead:${lead.id}` } },
        });
      } catch (error) {
        // An address that is no address: the message stays in the mailbox without a lead.
        if (!(error instanceof ApiError)) throw error;
      }
    });
  }
  if (waiting.length) await readTexts(client, box);
}

export async function sweepMailboxes(): Promise<void> {
  const boxes = await systemDb().mailbox.findMany({
    where: { account: { is: { mail: true, brokenAt: null } } },
    select: { id: true, workspaceId: true },
  });
  for (const { id, workspaceId } of boxes) await syncMailboxSoon(workspaceId, id);
}
