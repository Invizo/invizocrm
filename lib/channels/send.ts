import type { OutboxMessage } from "@prisma/client";
import { accessOf, accountOf, noteAccount, sendingNumber } from "@/lib/channels/access";
import { stopContact } from "@/lib/channels/stop";
import { sendMessage } from "@/lib/channels/telnyx";
import type { Channel, Outgoing, Problem, ProblemKind } from "@/lib/channels/types";
import { workspaceDb } from "@/lib/db";
import { MailError, type MailProblem, type SentMail } from "@/lib/mail/types";
import type { Content } from "@/lib/outbox/queue";

/** What the outbox does with each refusal: the first four hold back everything on the way, the others end one message. */
const OUTCOME: Record<ProblemKind, MailProblem> = {
  ...{ key: "key", balance: "credit", setup: "sender", busy: "busy" },
  ...{ stopped: "address", number: "address", window: "message", country: "message", refused: "message" },
};
/** The cause and what to do, for everyone who reads the outbox or the conversation. */
export const PROBLEM_WORDS: Partial<Record<ProblemKind, string>> = {
  key: "Telnyx does not accept the API key. Enter a new one in the settings under WhatsApp and SMS.",
  balance: "The Telnyx balance is used up. Top it up in the Telnyx portal.",
  stopped: "This person has stopped messages from your number.",
  window: "WhatsApp allows free text only for 24 hours after the client's last message. Send a template.",
  number: "This number does not exist or cannot get this kind of message.",
  country: "Sending to this country is not switched on. Add it in the settings under WhatsApp and SMS.",
};
export const wordsOf = (problem: Problem) => PROBLEM_WORDS[problem.kind] ?? problem.text;

/** Sends one WhatsApp or text message of the outbox. `key` makes a second try of the same message harmless. */
export async function sendOnChannel(row: OutboxMessage, content: Content, key: string): Promise<SentMail & { service: string }> {
  const channel = row.channel as Channel;
  const db = workspaceDb(row.workspaceId);
  const account = await accountOf(row.workspaceId);
  if (!account?.profileId) throw new MailError("sender", "No Telnyx account is connected.");
  const access = accessOf(account);
  if (!access) throw new MailError("key", "The saved Telnyx key cannot be read. Enter it again.");
  const number = await sendingNumber(row.workspaceId, channel, row.channelNumberId);
  if (!number)
    throw new MailError("sender", channel === "SMS" ? "No number for text messages is ready." : "No WhatsApp number is ready.");

  const base = { channel, id: key, from: number.number, to: row.toAddress };
  let message: Outgoing;
  if (content.kind === "text") message = { ...base, text: content.text };
  else if (content.kind !== "template") throw new MailError("message", "An email cannot be sent as a message.");
  else if (channel === "SMS") message = { ...base, text: content.text };
  else {
    const template = await db.messageTemplate.findFirst({ where: { id: content.templateId, channel: "WHATSAPP" } });
    if (!template?.outsideId || template.state !== "approved")
      throw new MailError("message", "This WhatsApp template is not approved.");
    message = { ...base, templateId: template.outsideId, values: content.values };
  }

  const sent = await sendMessage(access, account.profileId, message);
  if (sent.ok) {
    if (account.problem) await noteAccount(row.workspaceId, null);
    return { providerId: sent.value.providerId, service: "telnyx" };
  }
  const { problem } = sent;
  await noteAccount(row.workspaceId, problem);
  if (problem.kind === "stopped")
    await stopContact(row.workspaceId, channel, row.toAddress, "Stopped messages at the phone company");
  if (problem.kind === "number") await markUndeliverable(row.workspaceId, channel, row.toAddress);
  throw new MailError(OUTCOME[problem.kind], wordsOf(problem), problem.retryAfterSeconds);
}

/** Nothing more goes to this number on this channel. Taken back when consent is given again. */
export async function markUndeliverable(workspaceId: string, channel: Channel, value: string): Promise<void> {
  await workspaceDb(workspaceId).blockedAddress.createMany({
    data: [{ workspaceId, channel: channel === "SMS" ? "TEXT" : "WHATSAPP", value, reason: "undeliverable" }],
    skipDuplicates: true,
  });
}
