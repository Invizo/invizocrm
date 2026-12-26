import type { Mailbox, MailMessage, OutsideAccount, Prisma } from "@prisma/client";
import { z } from "zod";
import { workspaceDb, workspaceTx, type Tx } from "@/lib/db";
import { conflict, forbidden, invalid, notFound } from "@/lib/http/errors";
import {
  boxesFor,
  seenPeople,
  visibleMail,
  visibleMessage,
  withAddress,
  type LinkedPerson,
  type Viewer,
} from "@/lib/mailbox/access";
import { managedMailbox, withMailbox } from "@/lib/mailbox/accounts";
import { cleanMail, mailPage } from "@/lib/mailbox/clean";
import type { MailClient } from "@/lib/mailbox/client";
import { readMail, readPart, type MailBody, type MailPart } from "@/lib/mailbox/content";
import { MailboxError } from "@/lib/mailbox/imap";
import type { By } from "@/lib/records/engine";

type Deps = Parameters<typeof withMailbox>[1];
const PAGE = 30;
/** How long "is writing an answer" is believed without another sign. */
export const TYPING_FOR = 10 * 60_000;

// ------------------------------------------------------------------------------------------------ Lists

export type ThreadRow = {
  /** Its newest message. */
  id: string;
  subject: string;
  snippet: string;
  /** The other side: who wrote, or whom it went to. */
  who: string;
  at: string;
  count: number;
  unread: boolean;
  isPrivate: boolean;
  people: LinkedPerson[];
  assignedTo: string | null;
  typing: string | null;
};
export type ThreadsView = { threads: ThreadRow[]; more: boolean };

export const threadsInput = z.object({
  mailbox: z.string().min(1),
  view: z.enum(["inbox", "sent"]).default("inbox"),
  state: z.enum(["open", "done"]).default("open"),
  q: z.string().max(200).default(""),
  page: z.coerce.number().int().min(0).max(1000).default(0),
});

const has = (text: string) => ({ contains: text, mode: "insensitive" as const });
export const matching = (q: string): Prisma.MailMessageWhereInput => ({
  OR: [
    ...[{ subject: has(q) }, { snippet: has(q) }, { text: has(q) }, { fromName: has(q) }, { fromAddress: has(q) }],
    ...(q.includes("@") ? [{ toAddresses: { has: q.toLowerCase() } }, { ccAddresses: { has: q.toLowerCase() } }] : []),
  ],
});

async function nameOf(db: Tx, ids: (string | null | undefined)[]): Promise<Map<string, string>> {
  const wanted = ids.filter((id): id is string => Boolean(id));
  const members = await db.membership.findMany({
    where: { userId: { in: wanted } },
    select: { userId: true, user: { select: { name: true } } },
  });
  return new Map(members.map(({ userId, user }) => [userId, user.name]));
}

/** Conversations of one mailbox, for the people who read it. */
export const listThreads = (viewer: Viewer, input: z.infer<typeof threadsInput>): Promise<ThreadsView> =>
  workspaceTx(viewer.workspaceId, async (db) => {
    const box = (await boxesFor(db, viewer.access)).mine.find(({ id }) => id === input.mailbox);
    if (!box) throw notFound("Mailbox");
    const mailboxId = box.id;
    const q = input.q.trim();
    const done = box.ownerId
      ? null
      : (await db.mailThread.findMany({ where: { mailboxId, doneAt: { not: null } }, select: { threadKey: true } })).map(
          (one) => one.threadKey,
        );
    const groups = await db.mailMessage.groupBy({
      by: ["threadKey"],
      where: {
        mailboxId,
        incoming: input.view === "inbox",
        ...(q && matching(q)),
        // A search looks through what is done as well.
        ...(done && !q && input.view === "inbox" && { threadKey: input.state === "done" ? { in: done } : { notIn: done } }),
      },
      _max: { sentAt: true },
      orderBy: [{ _max: { sentAt: "desc" } }, { threadKey: "asc" }],
      skip: input.page * PAGE,
      take: PAGE + 1,
    });
    const keys = groups.slice(0, PAGE).map((group) => group.threadKey);
    const [messages, states] = await Promise.all([
      db.mailMessage.findMany({
        where: { mailboxId, threadKey: { in: keys } },
        orderBy: { sentAt: "desc" },
        omit: { text: true, html: true },
      }),
      db.mailThread.findMany({ where: { mailboxId, threadKey: { in: keys } } }),
    ]);
    const names = await nameOf(
      db,
      states.flatMap((one) => [one.assignedToId, one.typingById]),
    );
    const seen = await seenPeople(db, viewer.access, [...new Set(messages.flatMap((message) => message.people))]);
    return {
      more: groups.length > PAGE,
      threads: keys.flatMap((key): ThreadRow[] => {
        const all = messages.filter((message) => message.threadKey === key);
        const last = all[0];
        if (!last) return [];
        const theirs = all.find((message) => message.incoming);
        const state = states.find((one) => one.threadKey === key);
        const people = new Map(all.flatMap((one) => one.people).flatMap((ref) => (seen.has(ref) ? [[ref, seen.get(ref)!]] : [])));
        return [
          {
            ...{ id: last.id, subject: last.subject, snippet: last.snippet, count: all.length },
            // The time the list is sorted by: in the inbox, when they last wrote.
            at: (groups.find((group) => group.threadKey === key)?._max.sentAt ?? last.sentAt).toISOString(),
            who: theirs ? theirs.fromName || theirs.fromAddress : last.toAddresses.join(", "),
            unread: all.some((message) => message.incoming && !message.seen),
            isPrivate: last.isPrivate,
            people: [...people.values()],
            assignedTo: names.get(state?.assignedToId ?? "") ?? null,
            typing: typingName(state, viewer, names),
          },
        ];
      }),
    };
  });

function typingName(
  state: { typingById: string | null; typingAt: Date | null } | undefined,
  viewer: Viewer,
  names: Map<string, string>,
): string | null {
  if (!state?.typingById || !state.typingAt || state.typingById === viewer.access.userId) return null;
  return state.typingAt.getTime() > Date.now() - TYPING_FOR ? (names.get(state.typingById) ?? null) : null;
}

// ------------------------------------------------------------------------------------------------ One conversation

export type MessageHead = {
  id: string;
  from: { name: string | null; address: string };
  to: string[];
  cc: string[];
  at: string;
  incoming: boolean;
  snippet: string;
  isPrivate: boolean;
};
export type ThreadView = {
  subject: string;
  mailbox: { id: string; name: string; address: string; shared: boolean };
  /** True for those who read the mailbox itself. Others only see what is linked. */
  reads: boolean;
  /** Whether answers can be sent from it now. */
  connected: boolean;
  messages: MessageHead[];
  people: LinkedPerson[];
  assignedToId: string | null;
  assignedTo: string | null;
  done: boolean;
  typing: string | null;
  members: { id: string; name: string }[];
  /** An answer this person has begun. */
  draftId: string | null;
};

/** The conversation a message belongs to, as far as this person may see it. */
export const readThread = (viewer: Viewer, messageId: string): Promise<ThreadView> =>
  workspaceTx(viewer.workspaceId, async (db) => {
    const found = await visibleMessage(db, viewer, messageId);
    if (!found) throw notFound("Message");
    const { message, box, reads } = found;
    const where = { mailboxId: box.id, threadKey: message.threadKey };
    const all = await db.mailMessage.findMany({
      where: { AND: [where, visibleMail(reads ? { mine: [box], others: [] } : { mine: [], others: [box] })] },
      orderBy: [{ sentAt: "desc" }, { id: "asc" }],
      take: 200,
      omit: { text: true, html: true },
    });
    const seen = await seenPeople(db, viewer.access, [...new Set(all.flatMap((one) => one.people))]);
    const shown = reads ? all : all.filter((one) => one.people.some((ref) => seen.has(ref)));
    const account = await db.outsideAccount.findFirst({ where: { id: box.accountId } });
    const state = reads ? ((await db.mailThread.findFirst({ where })) ?? undefined) : undefined;
    const members = reads ? box.memberIds : [];
    const names = await nameOf(db, [...members, state?.assignedToId, state?.typingById]);
    const draft =
      reads &&
      (await db.mailDraft.findFirst({
        where: {
          ...{ mailboxId: box.id, userId: viewer.access.userId, sentAt: null, outboxId: null },
          answersId: { in: all.map((one) => one.id) },
        },
        orderBy: { updatedAt: "desc" },
      }));
    return {
      subject: message.subject,
      mailbox: { id: box.id, name: box.name, address: box.address, shared: !box.ownerId },
      ...{ reads, connected: Boolean(account?.mail) && !account?.brokenAt },
      messages: shown.reverse().map((one) => ({
        ...{ id: one.id, from: { name: one.fromName, address: one.fromAddress }, to: one.toAddresses, cc: one.ccAddresses },
        ...{ at: one.sentAt.toISOString(), incoming: one.incoming, snippet: one.snippet, isPrivate: one.isPrivate },
      })),
      people: [...new Map([...seen.values()].map((person) => [`${person.type}:${person.id}`, person])).values()],
      assignedToId: state?.assignedToId ?? null,
      assignedTo: names.get(state?.assignedToId ?? "") ?? null,
      done: Boolean(state?.doneAt),
      typing: typingName(state, viewer, names),
      members: members.flatMap((id) => (names.has(id) ? [{ id, name: names.get(id)! }] : [])),
      draftId: draft ? draft.id : null,
    };
  });

/** Reads something from the mailbox itself. Its own problems become an answer a person understands. */
async function live<T>(account: OutsideAccount | null, deps: Deps, work: (client: MailClient) => Promise<T>): Promise<T> {
  if (!account?.mail || account.brokenAt)
    throw conflict("not_connected", "This can only be read while the mailbox is connected.");
  try {
    return await withMailbox(account, deps, work);
  } catch (error) {
    if (!(error instanceof MailboxError)) throw error;
    if (error.kind === "gone") throw conflict("gone", "This message is not in the mailbox any more.");
    throw conflict("mailbox_unreachable", `The mailbox could not be read. ${error.message}`);
  }
}

type Found = { message: MailMessage; box: Mailbox; account: OutsideAccount | null };
async function findMessage(viewer: Viewer, id: string): Promise<Found & { reads: boolean }> {
  const db = workspaceDb(viewer.workspaceId);
  const found = await visibleMessage(db as unknown as Tx, viewer, id);
  if (!found) throw notFound("Message");
  return { ...found, account: await db.outsideAccount.findFirst({ where: { id: found.box.accountId } }) };
}

/** Text, layout and files. Mail with nobody the CRM knows is not kept here, so it comes from the mailbox each time. */
export async function bodyOf({ message, account }: Found, deps: Deps = {}): Promise<MailBody> {
  const { text, html, files, snippet } = message;
  if (text !== null) return { text, html, files: files as MailPart[], snippet };
  return live(account, deps, async (client) => readMail(await client.raw(message.outsideId)));
}

export type MessageView = {
  text: string;
  /** The finished page for the frame, or null when there is only text. */
  page: string | null;
  blockedImages: number;
  files: MailPart[];
};

export async function readMessage(viewer: Viewer, id: string, images: boolean, deps: Deps = {}): Promise<MessageView> {
  const found = await findMessage(viewer, id);
  const { text, html, files } = await bodyOf(found, deps);
  if (found.reads && !found.message.seen)
    await workspaceDb(viewer.workspaceId).mailMessage.updateMany({ where: { id }, data: { seen: true } });
  if (!html) return { text, files, page: null, blockedImages: 0 };
  const clean = cleanMail(html, { images, opens: (host) => `opens ${host}` });
  return { text, files, page: mailPage(clean.html, images), blockedImages: clean.blockedImages };
}

/** One attached file, from the mailbox itself: files are not kept in the CRM. */
export async function readFile(viewer: Viewer, id: string, part: number, deps: Deps = {}) {
  const { message, account } = await findMessage(viewer, id);
  const file = await live(account, deps, async (client) => readPart(await client.raw(message.outsideId), part));
  if (!file) throw notFound("File");
  return file;
}

// ------------------------------------------------------------------------------------------------ Changes

export const messageChange = z
  .object({
    isPrivate: z.boolean(),
    scope: z.enum(["message", "thread", "address"]).default("message"),
    assignedToId: z.string().nullable(),
    done: z.boolean(),
  })
  .partial();

/** Private marks, who answers, and what is done. Only for those who read the mailbox. */
export async function changeMessage(by: By, id: string, input: z.infer<typeof messageChange>): Promise<void> {
  const { workspaceId } = by;
  await workspaceTx(workspaceId, async (db) => {
    const found = await visibleMessage(db, by, id);
    if (!found) throw notFound("Message");
    if (!found.reads) throw forbidden("Only the people who read this mailbox can change this.");
    const { message, box } = found;
    const mailboxId = box.id;
    const { threadKey } = message;
    if (input.isPrivate !== undefined) {
      const { isPrivate, scope } = input;
      if (scope === "address") {
        await managedMailbox(db, by, box.id);
        const own = message.incoming ? [message.fromAddress] : [...message.toAddresses, ...message.ccAddresses];
        const left = box.privateAddresses.filter((address) => !own.includes(address));
        const privateAddresses = isPrivate ? [...new Set([...left, ...own])].slice(0, 500) : left;
        await db.mailbox.updateMany({ where: { id: box.id }, data: { privateAddresses } });
        if (!isPrivate)
          await db.mailMessage.updateMany({ where: { AND: [{ mailboxId }, withAddress(own)] }, data: { isPrivate } });
      } else
        await db.mailMessage.updateMany({ where: scope === "thread" ? { mailboxId, threadKey } : { id }, data: { isPrivate } });
    }
    if (input.assignedToId === undefined && input.done === undefined) return;
    if (box.ownerId) throw invalid("This is for shared mailboxes only.");
    if (input.assignedToId && !box.memberIds.includes(input.assignedToId))
      throw invalid("Choose somebody who reads this mailbox.", { assignedToId: "Choose somebody who reads this mailbox." });
    const data = {
      ...(input.assignedToId !== undefined && { assignedToId: input.assignedToId }),
      ...(input.done !== undefined && { doneAt: input.done ? new Date() : null }),
    };
    await db.mailThread.upsert({
      where: { mailboxId_threadKey: { mailboxId, threadKey } },
      create: { workspaceId, mailboxId, threadKey, ...data },
      update: data,
    });
  });
}
