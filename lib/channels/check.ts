import { accessOf, accountOf, noteAccount, SEND_ONLY } from "@/lib/channels/access";
import { keepNotices } from "@/lib/channels/notices";
import { workThroughNotices } from "@/lib/channels/receive";
import { listSmsNumbers, listTemplates, listWhatsappNumbers, missedEvents, readBalance } from "@/lib/channels/telnyx";
import { systemDb, workspaceDb } from "@/lib/db";
import { enqueue } from "@/lib/queue/jobs";

const HOUR = 3_600_000;
/** How long done notices stay, so that the same event is recognised when it is fetched again. */
const KEEP_MS = 30 * 24 * HOUR;

/** Every five minutes: each workspace with a provider account gets its own job, so one slow account holds up nobody. */
export async function sweepChannels(): Promise<void> {
  const accounts = await systemDb().channelAccount.findMany({ select: { workspaceId: true } });
  for (const { workspaceId } of accounts)
    await enqueue("channels.check", { workspaceId }, { jobId: `channels-check-${workspaceId}`, attempts: 1, removeOnFail: true });
  await systemDb().channelNotice.deleteMany({ where: { receivedAt: { lt: new Date(Date.now() - KEEP_MS) } } });
}

/** Fetches what the provider could not deliver, and once an hour the balance, the numbers and the templates. */
export async function checkChannels(workspaceId: string, now = new Date(), whole = false): Promise<void> {
  const account = await accountOf(workspaceId);
  const access = account && accessOf(account);
  if (!account?.profileId || !access) return;
  const db = workspaceDb(workspaceId);
  const missed = await missedEvents(access, account.profileId, account.fetchedUntil);
  if (missed.ok) {
    await keepNotices(workspaceId, missed.value.events);
    await db.channelAccount.update({
      where: { workspaceId },
      data: {
        // Two minutes are read twice, because a delivery fails some time after it started.
        fetchedUntil: new Date(now.getTime() - 2 * 60_000),
        ...(missed.value.complete ? {} : { gapFrom: account.gapFrom ?? account.fetchedUntil, gapTo: now }),
      },
    });
  } else await noteAccount(workspaceId, missed.problem);
  await workThroughNotices(workspaceId);

  if (!whole && account.checkedAt && now.getTime() - account.checkedAt.getTime() < HOUR - 60_000) return;
  const balance = await readBalance(access);
  if (balance.ok) {
    await noteAccount(
      workspaceId,
      balance.value.available > 0 ? null : { kind: "balance", code: null, text: "The Telnyx balance is used up." },
    );
    await db.channelAccount.update({
      where: { workspaceId },
      data: { balance: balance.value.available, currency: balance.value.currency },
    });
  } else return noteAccount(workspaceId, balance.problem);
  await checkNumbers(workspaceId);
  await checkTemplates(workspaceId);
  await db.channelAccount.update({ where: { workspaceId }, data: { checkedAt: now } });
}

async function checkNumbers(workspaceId: string): Promise<void> {
  const db = workspaceDb(workspaceId);
  const [account, numbers] = await Promise.all([accountOf(workspaceId), db.channelNumber.findMany()]);
  const access = account && accessOf(account);
  if (!access || !numbers.length) return;
  const [texts, whatsapp] = await Promise.all([
    numbers.some((row) => row.channel === "SMS") ? listSmsNumbers(access) : null,
    numbers.some((row) => row.channel === "WHATSAPP") ? listWhatsappNumbers(access) : null,
  ]);
  for (const row of numbers) {
    if (row.channel === "SMS" && texts?.ok) {
      const found = texts.value.find((entry) => entry.number === row.number);
      const stateText = !found ? "gone" : found.canReceive ? null : SEND_ONLY;
      await db.channelNumber.update({ where: { id: row.id }, data: { state: found?.canSend ? "ready" : "refused", stateText } });
    }
    if (row.channel === "WHATSAPP" && whatsapp?.ok) {
      const found = whatsapp.value.find((entry) => entry.number === row.number);
      await db.channelNumber.update({
        where: { id: row.id },
        data: found
          ? {
              state: found.ready ? "ready" : "waiting",
              stateText: found.status,
              quality: found.quality,
              accountId: found.accountId,
            }
          : { state: "refused", stateText: "gone" },
      });
    }
  }
}

/** Templates are written and approved at Meta. Here they get a name, a state and the CRM fields that fill their gaps. */
export async function checkTemplates(workspaceId: string): Promise<void> {
  const db = workspaceDb(workspaceId);
  const [account, numbers] = await Promise.all([
    accountOf(workspaceId),
    db.channelNumber.findMany({ where: { channel: "WHATSAPP", accountId: { not: null } }, select: { accountId: true } }),
  ]);
  const access = account && accessOf(account);
  if (!access) return;
  const seen: string[] = [];
  for (const accountId of new Set(numbers.map((row) => row.accountId!))) {
    const listed = await listTemplates(access, accountId);
    // Without a full answer nothing is taken away.
    if (!listed.ok) return;
    for (const { id, name, language, state, reason, text } of listed.value) {
      seen.push(id);
      const before = await db.messageTemplate.findFirst({ where: { channel: "WHATSAPP", outsideId: id } });
      const facts = { outsideName: name, language, state, stateReason: reason };
      if (!before)
        await db.messageTemplate.create({
          data: {
            ...{ ...facts, workspaceId, channel: "WHATSAPP", outsideId: id, name: name.replace(/_/g, " ") },
            ...{ blocks: [{ type: "text", text: text ?? "", fields: [] }], updatedByName: "InvizoCRM" },
          },
        });
      else {
        const [block] = before.blocks as { type: string; text: string; fields?: string[] }[];
        await db.messageTemplate.update({
          where: { id: before.id },
          data: { ...facts, ...(text && block?.text !== text ? { blocks: [{ ...block, type: "text", text }] } : {}) },
        });
      }
    }
  }
  await db.messageTemplate.updateMany({
    where: { channel: "WHATSAPP", outsideId: { notIn: seen } },
    data: { state: "refused", stateReason: "This template is no longer at WhatsApp." },
  });
}
