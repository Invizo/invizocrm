import type { TelnyxAccess } from "@/lib/channels/telnyx/client";
import { randomBytes } from "node:crypto";
import { z } from "zod";
import type { CrmContext } from "@/lib/access/context";
import { requireSettings } from "@/lib/access/require";
import { accessOf, accountOf, CHANNEL_HEALTH, CHANNEL_SECRET, SEND_ONLY } from "@/lib/channels/access";
import { checkChannels } from "@/lib/channels/check";
import { templateOf, type StoredBlock } from "@/lib/channels/templates";
import { PROBLEM_WORDS, wordsOf } from "@/lib/channels/send";
import {
  connectNumber,
  listSmsNumbers,
  listWhatsappNumbers,
  readBalance,
  readPublicKey,
  saveProfile,
} from "@/lib/channels/telnyx";
import type { Problem, ProblemKind } from "@/lib/channels/types";
import { workspaceDb, workspaceTx, type Tx } from "@/lib/db";
import { recordChange } from "@/lib/history/record";
import { ApiError, conflict, invalid, notFound } from "@/lib/http/errors";
import { forgetHealth } from "@/lib/integrations/health";
import { queueMessage, wakeOutbox } from "@/lib/outbox/queue";
import { toInternational } from "@/lib/records/values";
import { encrypt, secretHint } from "@/lib/security/encrypt";
import { appAddress } from "@/lib/settings/address";
import { FIELD_NAMES } from "@/lib/templates/fields";

/** The agency's own Telnyx account: its key, its numbers, and which website each number belongs to. */

type By = Pick<CrmContext, "workspaceId" | "access" | "actor" | "user" | "workspace">;
type Deps = { fetch?: typeof fetch };

export const accountInput = z.object({
  /** Empty: the key saved before. */
  apiKey: z.string().trim().max(500).default(""),
  publicKey: z.string().trim().min(1, "Enter the public key.").max(200),
  countries: z
    .array(z.string().regex(/^[A-Z]{2}$/))
    .min(1, "Choose at least one country.")
    .max(250),
});
export const numberInput = z.object({
  channel: z.enum(["WHATSAPP", "SMS"]),
  number: z.string().min(4).max(20),
  websiteId: z.number().int(),
  botEnabled: z.boolean().default(false),
  /** The number belongs to another profile at the provider, and the admin wants it here. */
  takeOver: z.boolean().default(false),
});
export const numberChange = z.object({ websiteId: z.number().int().optional(), botEnabled: z.boolean().optional() });
export const testInput = z.object({ to: z.string().trim().min(4, "Enter a phone number.").max(40) });
export const fieldsInput = z.object({ fields: z.array(z.enum(FIELD_NAMES).or(z.literal(""))).max(20) });

const subject = (by: By) => ({ type: "workspace", id: by.workspaceId, label: "WhatsApp and SMS" });
const noted = (db: Tx, by: By, field: string, from: unknown, to: unknown) =>
  recordChange(db, by.workspaceId, by.actor, "settings", subject(by), { [field]: { from, to } });

const refuse = (problem: Problem, field?: string): ApiError =>
  field && problem.kind === "key"
    ? invalid(wordsOf(problem), { [field]: wordsOf(problem) })
    : new ApiError(problem.kind === "busy" ? 503 : 422, problem.kind, wordsOf(problem));

async function needAccess(workspaceId: string, deps: Deps) {
  const account = await accountOf(workspaceId);
  const access = account && accessOf(account);
  if (!account?.profileId || !access) throw conflict("no_account", "Connect your Telnyx account first.");
  return { account, profileId: account.profileId, access: { ...access, ...deps } satisfies TelnyxAccess };
}

export async function readChannels(by: By) {
  requireSettings(by, "workspace");
  const db = workspaceDb(by.workspaceId);
  const now = new Date();
  const month = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), 1));
  const [account, numbers, websites, templates, held, sent] = await Promise.all([
    accountOf(by.workspaceId),
    db.channelNumber.findMany({ orderBy: [{ channel: "asc" }, { createdAt: "asc" }] }),
    db.website.findMany({ orderBy: { id: "asc" }, select: { id: true, name: true, supportBot: { select: { enabled: true } } } }),
    db.messageTemplate.findMany({ where: { channel: "WHATSAPP" }, orderBy: { name: "asc" } }),
    db.outboxMessage.count({ where: { channel: { in: ["SMS", "WHATSAPP"] }, status: "HELD" } }),
    db.outboxMessage.groupBy({
      by: ["channelNumberId", "channel"],
      where: { channel: { in: ["SMS", "WHATSAPP"] }, sentAt: { gte: month } },
      _count: { _all: true },
    }),
  ]);
  return {
    account: account && {
      ...{ keyHint: account.keyHint, publicKey: account.publicKey, countries: account.countries },
      ...{ balance: account.balance === null ? null : Number(account.balance), currency: account.currency },
      problem: account.problem && {
        kind: account.problem as ProblemKind,
        text: PROBLEM_WORDS[account.problem as ProblemKind] ?? account.problemText ?? "",
      },
      checkedAt: account.checkedAt?.toISOString() ?? null,
      lastNoticeAt: account.lastNoticeAt?.toISOString() ?? null,
      gap: account.gapFrom && account.gapTo ? { from: account.gapFrom.toISOString(), to: account.gapTo.toISOString() } : null,
    },
    country: by.workspace.country,
    held,
    numbers: numbers.map((row) => ({
      ...{ id: row.id, channel: row.channel as "WHATSAPP" | "SMS", number: row.number, name: row.name },
      ...{ state: row.state, stateText: row.stateText, quality: row.quality, websiteId: row.websiteId },
      botEnabled: row.botEnabled,
      canReceive: row.stateText !== SEND_ONLY,
      sentThisMonth: sent.find((entry) => entry.channelNumberId === row.id)?._count._all ?? 0,
    })),
    websites: websites.map((row) => ({ id: row.id, name: row.name, botOn: Boolean(row.supportBot?.enabled) })),
    templates: templates.map(templateOf),
  };
}
export type ChannelsView = Awaited<ReturnType<typeof readChannels>>;

/** Checks the key, sets up the messaging profile, and lets waiting messages go. */
export async function saveAccount(by: By, input: z.infer<typeof accountInput>, deps: Deps = {}): Promise<void> {
  requireSettings(by, "workspace");
  const { workspaceId } = by;
  const old = await accountOf(workspaceId);
  const apiKey = input.apiKey || (old && accessOf(old)?.apiKey) || "";
  if (!apiKey) throw invalid("Enter the API key.", { apiKey: "Enter the API key." });
  if (!readPublicKey(input.publicKey))
    throw invalid("This is not a public key.", { publicKey: "This is not a public key. Copy it from the Telnyx portal." });
  const access: TelnyxAccess = { apiKey, ...deps };
  const balance = await readBalance(access);
  if (!balance.ok) throw refuse(balance.problem, "apiKey");
  const hookToken = old?.hookToken ?? randomBytes(24).toString("base64url");
  const profile = { name: "InvizoCRM", webhookUrl: appAddress(`/api/hooks/telnyx/${hookToken}`), countries: input.countries };
  let saved = await saveProfile(access, { ...profile, profileId: old?.profileId ?? null });
  // The key may be of another account, where the old profile does not exist.
  if (!saved.ok && old?.profileId && input.apiKey && saved.problem.kind !== "busy")
    saved = await saveProfile(access, { ...profile, profileId: null });
  if (!saved.ok) throw refuse(saved.problem, "apiKey");
  const { available, currency } = balance.value;
  const data = {
    ...{ apiKey: encrypt(apiKey, CHANNEL_SECRET), keyHint: secretHint(apiKey), publicKey: input.publicKey.trim() },
    ...{ profileId: saved.value.profileId, countries: input.countries, balance: available, currency },
    ...{ problem: available > 0 ? null : "balance", problemText: null, checkedAt: null, createdById: by.user.id },
  };
  await workspaceTx(workspaceId, async (db) => {
    await db.channelAccount.upsert({
      where: { workspaceId },
      create: { ...data, workspaceId, hookToken },
      update: data,
    });
    await noted(db, by, "telnyxAccount", old ? old.keyHint : null, data.keyHint);
  });
  await release(workspaceId);
}

async function release(workspaceId: string): Promise<void> {
  await workspaceDb(workspaceId).outboxMessage.updateMany({
    where: { channel: { in: ["SMS", "WHATSAPP"] }, status: "HELD" },
    data: { status: "QUEUED", sendAfter: new Date(), errorCode: null, error: null, attempts: 0 },
  });
  await forgetHealth(workspaceId, CHANNEL_HEALTH);
  wakeOutbox(workspaceId);
}

/** Looks at the account now, instead of within the hour. */
export async function checkNow(by: By): Promise<void> {
  requireSettings(by, "workspace");
  const before = (await needAccess(by.workspaceId, {})).account;
  await checkChannels(by.workspaceId, new Date(), true);
  const after = await accountOf(by.workspaceId);
  if (before.problem && !after?.problem) await release(by.workspaceId);
}

/** The numbers of the account that are not connected yet. */
export async function offeredNumbers(by: By, deps: Deps = {}) {
  requireSettings(by, "workspace");
  const { access, profileId } = await needAccess(by.workspaceId, deps);
  const [texts, whatsapp, connected] = await Promise.all([
    listSmsNumbers(access),
    listWhatsappNumbers(access),
    workspaceDb(by.workspaceId).channelNumber.findMany({ select: { channel: true, number: true } }),
  ]);
  if (!texts.ok && !whatsapp.ok) throw refuse(texts.problem);
  const free = (channel: string, number: string) => !connected.some((row) => row.channel === channel && row.number === number);
  return {
    sms: texts.ok
      ? texts.value
          .filter((entry) => free("SMS", entry.number))
          .map((entry) => ({
            ...{ number: entry.number, country: entry.country, canSend: entry.canSend, canReceive: entry.canReceive },
            taken: Boolean(entry.profileId && entry.profileId !== profileId),
          }))
      : [],
    whatsapp: whatsapp.ok
      ? whatsapp.value
          .filter((entry) => free("WHATSAPP", entry.number))
          .map(({ number, name, ready, status, alsoInApp }) => ({ number, name, ready, status, alsoInApp }))
      : [],
  };
}

export async function addNumber(by: By, input: z.infer<typeof numberInput>, deps: Deps = {}): Promise<{ id: string }> {
  requireSettings(by, "workspace");
  const { workspaceId } = by;
  const { access, profileId } = await needAccess(workspaceId, deps);
  const db = workspaceDb(workspaceId);
  if (!(await db.website.findFirst({ where: { id: input.websiteId } }))) throw notFound("This website");
  const facts = { workspaceId, websiteId: input.websiteId, channel: input.channel, number: input.number };
  let data;
  if (input.channel === "SMS") {
    const listed = await listSmsNumbers(access);
    if (!listed.ok) throw refuse(listed.problem);
    const found = listed.value.find((entry) => entry.number === input.number);
    if (!found) throw notFound("This number");
    if (!found.canSend) throw conflict("cannot_send", "This number cannot send text messages.");
    if (found.profileId && found.profileId !== profileId && !input.takeOver)
      throw conflict("taken", "Another system uses this number at Telnyx. Its messages would come here instead.");
    const done = await connectNumber(access, profileId, { channel: "SMS", id: found.id });
    if (!done.ok) throw refuse(done.problem);
    data = {
      ...{ ...facts, outsideId: found.id, state: "ready", stateText: found.canReceive ? null : SEND_ONLY },
      botEnabled: input.botEnabled && found.canReceive,
    };
  } else {
    const listed = await listWhatsappNumbers(access);
    if (!listed.ok) throw refuse(listed.problem);
    const found = listed.value.find((entry) => entry.number === input.number);
    if (!found) throw notFound("This number");
    const done = await connectNumber(access, profileId, { channel: "WHATSAPP", number: found.number });
    if (!done.ok) throw refuse(done.problem);
    data = {
      ...{ ...facts, name: found.name, accountId: found.accountId, quality: found.quality, stateText: found.status },
      ...{ state: found.ready ? "ready" : "waiting", botEnabled: input.botEnabled },
    };
  }
  const id = await workspaceTx(workspaceId, async (tx) => {
    const row = await tx.channelNumber.create({ data });
    await noted(tx, by, "channelNumber", null, `${input.channel === "SMS" ? "SMS" : "WhatsApp"} ${input.number}`);
    return row.id;
  });
  await release(workspaceId);
  return { id };
}

export async function changeNumber(by: By, id: string, input: z.infer<typeof numberChange>): Promise<void> {
  requireSettings(by, "workspace");
  await workspaceTx(by.workspaceId, async (db) => {
    const row = await db.channelNumber.findFirst({ where: { id } });
    if (!row) throw notFound("This number");
    if (input.websiteId && !(await db.website.findFirst({ where: { id: input.websiteId } }))) throw notFound("This website");
    if (input.botEnabled && row.stateText === SEND_ONLY)
      throw conflict("send_only", "Clients cannot answer this number, so the chatbot cannot work on it.");
    await db.channelNumber.update({ where: { id }, data: input });
    if (input.botEnabled !== undefined && input.botEnabled !== row.botEnabled)
      await noted(db, by, "channelBot", row.botEnabled, input.botEnabled);
  });
}

/** The conversations stay. New messages to this number are no longer taken. */
export async function removeNumber(by: By, id: string): Promise<void> {
  requireSettings(by, "workspace");
  await workspaceTx(by.workspaceId, async (db) => {
    const row = await db.channelNumber.findFirst({ where: { id } });
    if (!row) throw notFound();
    await db.channelNumber.delete({ where: { id } });
    await noted(db, by, "channelNumber", `${row.channel === "SMS" ? "SMS" : "WhatsApp"} ${row.number}`, null);
  });
}

/** The key is deleted here. Numbers and conversations stay for the next account. */
export async function removeAccount(by: By): Promise<void> {
  requireSettings(by, "workspace");
  await workspaceTx(by.workspaceId, async (db) => {
    const old = await db.channelAccount.findUnique({ where: { workspaceId: by.workspaceId } });
    if (!old) return;
    await db.channelAccount.delete({ where: { workspaceId: by.workspaceId } });
    await noted(db, by, "telnyxAccount", old.keyHint, null);
  });
  await forgetHealth(by.workspaceId, CHANNEL_HEALTH);
}

export async function sendTest(by: By, id: string, input: z.infer<typeof testInput>): Promise<void> {
  requireSettings(by, "workspace");
  const db = workspaceDb(by.workspaceId);
  const row = await db.channelNumber.findFirst({ where: { id } });
  if (!row) throw notFound("This number");
  if (row.state !== "ready") throw conflict("not_ready", "This number cannot send yet.");
  const to = toInternational(input.to, by.workspace.country);
  if (!to) throw invalid("This is not a phone number.", { to: "Enter the number with its country code." });
  await queueMessage(db, by.workspaceId, {
    ...{ channel: row.channel, purpose: "test", to, channelNumberId: row.id, by: { id: by.user.id, name: by.actor.name } },
    content: { kind: "text", text: `Test message from ${by.workspace.name}. Your number works.` },
  });
}

/** The CRM fields that fill the gaps of a WhatsApp template. */
export async function saveTemplateFields(by: By, id: string, input: z.infer<typeof fieldsInput>): Promise<void> {
  requireSettings(by, "workspace");
  const db = workspaceDb(by.workspaceId);
  const row = await db.messageTemplate.findFirst({ where: { id, channel: "WHATSAPP" } });
  if (!row) throw notFound("This template");
  const [block] = row.blocks as StoredBlock[];
  await db.messageTemplate.update({
    where: { id },
    data: { blocks: [{ ...block, type: "text", text: block?.text ?? "", fields: input.fields }], updatedByName: by.actor.name },
  });
}

export async function hideGap(by: By): Promise<void> {
  requireSettings(by, "workspace");
  await workspaceDb(by.workspaceId).channelAccount.updateMany({
    where: { workspaceId: by.workspaceId },
    data: { gapFrom: null, gapTo: null },
  });
}
