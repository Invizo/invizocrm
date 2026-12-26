import type { Mailbox, OutsideAccount } from "@prisma/client";
import { z } from "zod";
import type { CrmContext } from "@/lib/access/context";
import { requireSettings } from "@/lib/access/require";
import { accessPurpose, keepAccess } from "@/lib/calendar/outside/accounts";
import { appOf, giveBack, isProvider, PROVIDERS, type Deps, type Provider, type Tokens } from "@/lib/calendar/outside/providers";
import { workspaceDb, workspaceTx, type Tx } from "@/lib/db";
import { recordChange } from "@/lib/history/record";
import { conflict, forbidden, invalid, notFound } from "@/lib/http/errors";
import { checkSmtp, type SmtpServer } from "@/lib/mail/smtp";
import { MailError } from "@/lib/mail/types";
import { readsMailbox } from "@/lib/mailbox/access";
import { googleClient } from "@/lib/mailbox/by-google";
import { imapClient, type ImapAccess } from "@/lib/mailbox/by-imap";
import { microsoftClient } from "@/lib/mailbox/by-microsoft";
import { mailProblem, type MailClient, type MailFolder } from "@/lib/mailbox/client";
import { MailboxError, type ImapServer } from "@/lib/mailbox/imap";
import { cancelWaiting } from "@/lib/outbox/queue";
import { enqueue } from "@/lib/queue/jobs";
import { encrypt, readSecret } from "@/lib/security/encrypt";

/**
 * Connecting, changing and disconnecting mailboxes. A personal mailbox belongs to the person who connected it: admins
 * neither see nor change it. A shared one belongs to the workspace and is set up by admins.
 */

type By = Pick<CrmContext, "workspaceId" | "access" | "actor">;
type Connected = Mailbox & { account: OutsideAccount };
export type NewMailbox = { shared: boolean; days: number };
const DAY = 86_400_000;

// ------------------------------------------------------------------------------------------------ Opening

/** Does the work with an open mailbox. Whatever goes wrong comes out as a `MailboxError` or, for sending, a `MailError`. */
export async function withMailbox<T>(account: OutsideAccount, deps: Deps, work: (client: MailClient) => Promise<T>): Promise<T> {
  let close: (() => Promise<void>) | undefined;
  try {
    if (account.provider === "google") return await work(googleClient(keepAccess(account, deps), deps));
    if (account.provider === "microsoft") return await work(microsoftClient(keepAccess(account, deps), deps));
    const saved = readSecret(account.access, accessPurpose(account.workspaceId, account.userId));
    if (!saved) throw new MailboxError("access", "The saved password cannot be read.");
    const opened = imapClient(JSON.parse(saved) as ImapAccess);
    close = opened.close;
    return await work(opened.client);
  } catch (error) {
    if (error instanceof MailError) throw error;
    const problem = mailProblem(error);
    if (problem !== error && problem.message === "The mailbox could not be read.")
      console.error("[mailbox]", error instanceof Error ? error.message.slice(0, 300) : "");
    throw problem;
  } finally {
    await close?.();
  }
}

/** Looks for new mail now. A lost wake-up is made good by the regular check. */
export async function syncMailboxSoon(workspaceId: string, mailboxId: string, delay = 0): Promise<void> {
  await enqueue(
    "mailbox.sync",
    { workspaceId, mailboxId },
    { jobId: `mailbox-${mailboxId}${delay ? "-later" : ""}`, attempts: 1, removeOnFail: true, delay },
  ).catch((error: unknown) =>
    console.warn("[mailbox] could not wake the worker", error instanceof Error ? error.message.slice(0, 200) : ""),
  );
}

// ------------------------------------------------------------------------------------------------ Connecting

/** The page of Google or Microsoft is opened by `beginConnect`; this only checks who may start it. */
export function requireMailboxRights(by: By, shared: boolean): void {
  if (shared) requireSettings(by, "workspace");
}

/** Keeps an account that was just signed in to, and its mailbox. Connecting the same address again repairs it. */
export async function keepMailbox(
  by: By,
  { provider, address: given, access }: { provider: string; address: string; access: string },
  { shared, days }: NewMailbox,
): Promise<void> {
  requireMailboxRights(by, shared);
  const { workspaceId } = by;
  const { userId } = by.access;
  const address = given.toLowerCase();
  const id = await workspaceTx(workspaceId, async (db) => {
    const taken = await db.mailbox.findFirst({
      where: {
        address,
        ownerId: shared ? null : userId,
        account: { is: { OR: [{ userId: { not: userId } }, { provider: { not: provider } }] } },
      },
      include: { account: true },
    });
    // Somebody else, or another way of signing in, takes over a mailbox whose access is gone.
    if (taken?.account.mail) throw conflict("in_use", "This mailbox is already connected.");
    const works = { access, mail: true, brokenAt: null, brokenReason: null };
    const key = { workspaceId, userId, provider, address: given };
    const account = await db.outsideAccount.upsert({
      where: { workspaceId_userId_provider_address: key },
      create: { ...key, ...works },
      update: works,
    });
    const mine = await db.mailbox.findFirst({ where: { accountId: account.id } });
    if (mine && (mine.ownerId === null) !== shared) throw conflict("in_use", "This mailbox is already connected.");
    const before = mine ?? taken;
    if (before) {
      const same = before.accountId === account.id;
      await db.mailbox.update({
        where: { id: before.id },
        // Positions of one provider say nothing to another.
        data: { accountId: account.id, error: null, failingSince: null, ...(!same && { positions: {}, folders: [] }) },
      });
      if (!same && !taken?.account.calendar) await db.outsideAccount.deleteMany({ where: { id: before.accountId } });
      return before.id;
    }
    const created = await db.mailbox.create({
      data: {
        ...{ workspaceId, accountId: account.id, address, name: address },
        ...{ ownerId: shared ? null : userId, memberIds: shared ? [userId] : [] },
        startOn: new Date(Date.now() - days * DAY),
      },
    });
    if (shared) await recordChange(db, workspaceId, by.actor, "created", { type: "mailbox", id: created.id, label: address }, {});
    return created.id;
  });
  await syncMailboxSoon(workspaceId, id);
}

const server = z.object({
  host: z
    .string()
    .trim()
    .toLowerCase()
    .regex(/^[a-z0-9.:-]{1,253}$/, "Enter the name of the server."),
  port: z.number().int().min(1).max(65535),
  security: z.enum(["tls", "starttls"]),
});
const start = { shared: z.boolean().default(false), days: z.number().int().min(1).max(3650).default(90) };
export const providerInput = z.object({ provider: z.enum(PROVIDERS), ...start });
export const imapInput = z.object({
  address: z.string().trim().toLowerCase().email("Enter an email address.").max(200),
  user: z.string().trim().max(200).default(""),
  password: z.string().min(1, "Enter the password.").max(500),
  imap: server,
  smtp: server,
  ...start,
});

/** Signs in to both servers before anything is kept, so that a typing mistake shows at once. */
export async function connectImap(by: By, input: z.infer<typeof imapInput>): Promise<void> {
  requireMailboxRights(by, input.shared);
  const user = input.user || input.address;
  // Admins may use a server in the own network. Everybody else could look around there by trying addresses.
  const signIn = { user, password: input.password, publicOnly: !by.access.admin };
  const access: ImapAccess = {
    imap: { ...input.imap, ...signIn } satisfies ImapServer,
    smtp: { ...input.smtp, ...signIn } satisfies SmtpServer,
  };
  const opened = imapClient(access);
  try {
    const folders = await opened.client.folders();
    if (!folders.some((folder) => folder.kind === "inbox")) throw invalid("This mailbox has no inbox.");
  } catch (error) {
    if (error instanceof MailboxError) throw invalid(`Reading mail did not work. ${error.message}`);
    throw error;
  } finally {
    await opened.close();
  }
  try {
    await checkSmtp(access.smtp);
  } catch (error) {
    if (error instanceof MailError) throw invalid(`Sending mail did not work. ${error.message}`);
    throw error;
  }
  const stored = encrypt(JSON.stringify(access), accessPurpose(by.workspaceId, by.access.userId));
  await keepMailbox(by, { provider: "imap", address: input.address, access: stored }, input);
}

// ------------------------------------------------------------------------------------------------ The settings page

export type MailboxView = {
  id: string;
  provider: Provider | "imap";
  address: string;
  name: string;
  shared: boolean;
  /** False for members of a shared mailbox, who may use it but not change it. */
  mine: boolean;
  memberIds: string[];
  visibility: "record" | "team" | "owner";
  folders: string[];
  startOn: string;
  makeLeads: boolean;
  signature: string;
  privateAddresses: string[];
  checkedAt: string | null;
  firstSync: boolean;
  state: "works" | "failing" | "broken" | "disconnected";
  problem: string | null;
};
export type MailboxesView = { providers: { id: Provider; ready: boolean }[]; mailboxes: MailboxView[] };

const manages = (box: Mailbox, by: Pick<By, "access">) => (box.ownerId ? box.ownerId === by.access.userId : by.access.admin);

const viewOf = (box: Connected, by: By): MailboxView => ({
  ...{ id: box.id, provider: box.account.provider as MailboxView["provider"], address: box.address, name: box.name },
  ...{ shared: box.ownerId === null, mine: manages(box, by), memberIds: box.memberIds, folders: box.folders },
  visibility: box.visibility as MailboxView["visibility"],
  startOn: box.startOn.toISOString().slice(0, 10),
  ...{ makeLeads: box.makeLeads, signature: box.signature, privateAddresses: box.privateAddresses },
  checkedAt: box.checkedAt?.toISOString() ?? null,
  firstSync: box.firstSyncAt === null,
  state: !box.account.mail ? "disconnected" : box.account.brokenAt ? "broken" : box.error ? "failing" : "works",
  problem: box.account.brokenReason ?? box.error,
});

export async function readMailboxes(by: By): Promise<MailboxesView> {
  const boxes = await workspaceDb(by.workspaceId).mailbox.findMany({
    include: { account: true },
    orderBy: [{ ownerId: "asc" }, { createdAt: "asc" }],
  });
  return {
    providers: PROVIDERS.map((id) => ({ id, ready: appOf(id, ["mail"]) !== null })),
    mailboxes: boxes.filter((box) => manages(box, by) || readsMailbox(box, by.access)).map((box) => viewOf(box, by)),
  };
}

export async function managedMailbox(db: Pick<Tx, "mailbox">, by: Pick<By, "access">, id: string): Promise<Connected> {
  const box = await db.mailbox.findFirst({ where: { id }, include: { account: true } });
  if (!box || !(manages(box, by) || readsMailbox(box, by.access))) throw notFound("This mailbox");
  if (!manages(box, by)) throw forbidden("Only an admin can change a shared mailbox.");
  return box;
}

/** The folders as the provider names them, to choose from. */
export async function mailboxFolders(by: By, id: string, deps: Deps = {}): Promise<{ folders: MailFolder[] }> {
  const box = await managedMailbox(workspaceDb(by.workspaceId) as unknown as Tx, by, id);
  if (!box.account.mail) throw conflict("not_connected", "This mailbox is not connected.");
  try {
    return { folders: await withMailbox(box.account, deps, (client) => client.folders()) };
  } catch (error) {
    if (error instanceof MailboxError) throw conflict("mailbox", error.message);
    throw error;
  }
}

const address = z.string().trim().toLowerCase().max(320);
export const mailboxChange = z
  .object({
    name: z.string().trim().min(1, "Enter a name.").max(100),
    memberIds: z.array(z.string()).max(200),
    visibility: z.enum(["record", "team", "owner"]),
    folders: z.array(z.string().min(1).max(500)).max(50),
    startOn: z.iso.date(),
    makeLeads: z.boolean(),
    signature: z.string().max(2000),
    privateAddresses: z.array(address).max(500),
  })
  .partial();

export async function changeMailbox(by: By, id: string, input: z.infer<typeof mailboxChange>): Promise<void> {
  const { workspaceId } = by;
  await workspaceTx(workspaceId, async (db) => {
    const box = await managedMailbox(db, by, id);
    const shared = box.ownerId === null;
    if (!shared && (input.makeLeads || input.memberIds?.length)) throw invalid("This is only for shared mailboxes.");
    if (shared && input.visibility === "team") throw invalid("A shared mailbox has no team.");
    if (input.memberIds) {
      const active = await db.membership.count({ where: { userId: { in: input.memberIds }, deactivatedAt: null } });
      if (active !== new Set(input.memberIds).size) throw invalid("Choose people of this workspace.");
    }
    const startOn = input.startOn ? new Date(`${input.startOn}T00:00:00Z`) : undefined;
    const earlier = startOn && startOn < box.startOn;
    // Folders that are read from now on begin at the start date. An earlier date reads everything again; what is here
    // already is not stored twice.
    const { folders, startOn: _, ...rest } = input;
    await db.mailbox.update({
      where: { id },
      data: { ...rest, ...(folders && { folders }), ...(startOn && { startOn }), ...(earlier && { positions: {} }) },
    });
    if (shared) {
      const old = (value: unknown) => (Array.isArray(value) ? value.join(", ") : value);
      const changes = Object.fromEntries(
        (["name", "visibility", "makeLeads"] as const)
          .filter((field) => input[field] !== undefined && input[field] !== box[field])
          .map((field) => [field, { from: old(box[field]), to: old(input[field]) }]),
      );
      const about = { type: "mailbox", id, label: box.address };
      await recordChange(db, workspaceId, by.actor, "updated", about, changes as never);
    }
  });
  if (input.folders || input.startOn) await syncMailboxSoon(workspaceId, id);
}

/** Forgets the access. The person decides whether the messages that were read stay. */
export async function disconnectMailbox(by: By, id: string, keep: boolean, deps: Deps = {}): Promise<void> {
  const { workspaceId } = by;
  const account = await workspaceTx(workspaceId, async (db) => {
    const box = await managedMailbox(db, by, id);
    const { account } = box;
    await cancelWaiting(db, { mailboxId: id });
    await db.mailDraft.updateMany({
      where: { mailboxId: id, outboxId: { not: null } },
      data: { outboxId: null, sendAt: null, error: "The mailbox was disconnected before this was sent." },
    });
    if (box.ownerId === null)
      await recordChange(
        db,
        workspaceId,
        by.actor,
        keep ? "updated" : "deleted",
        { type: "mailbox", id, label: box.address },
        {},
      );
    if (keep) {
      await db.outsideAccount.update({
        where: { id: account.id },
        data: { mail: false, ...(!account.calendar && { access: "", brokenAt: null, brokenReason: null }) },
      });
      await db.mailbox.update({ where: { id }, data: { error: null, failingSince: null, positions: {} } });
      return account;
    }
    await db.mailThread.deleteMany({ where: { mailboxId: id } });
    await db.mailDraft.deleteMany({ where: { mailboxId: id } });
    if (account.calendar) {
      await db.mailbox.delete({ where: { id } });
      await db.outsideAccount.update({ where: { id: account.id }, data: { mail: false } });
    } else await db.outsideAccount.delete({ where: { id: account.id } });
    return account;
  });
  if (account.calendar) return;
  const saved = readSecret(account.access, accessPurpose(workspaceId, account.userId));
  if (saved && isProvider(account.provider)) await giveBack(account.provider, JSON.parse(saved) as Tokens, deps);
}
