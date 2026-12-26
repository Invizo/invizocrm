import type { ChannelAccount, ChannelNumber } from "@prisma/client";
import { workspaceDb } from "@/lib/db";
import { noteRefused, noteWorked } from "@/lib/integrations/health";
import type { Channel, Problem } from "@/lib/channels/types";
import type { TelnyxAccess } from "@/lib/channels/telnyx/client";
import { readSecret } from "@/lib/security/encrypt";

/** What the saved key is encrypted for. */
export const CHANNEL_SECRET = "channel-account";
/** The name the health notes and the Integrations page use. */
export const CHANNEL_HEALTH = "telnyx";

/** A number that is connected but cannot get answers, in countries where texts only go out. */
export const SEND_ONLY = "send_only";

export const accountOf = (workspaceId: string) => workspaceDb(workspaceId).channelAccount.findUnique({ where: { workspaceId } });

/** The key of an account, or null when it was encrypted with another server key. */
export function accessOf(account: Pick<ChannelAccount, "apiKey">): TelnyxAccess | null {
  const apiKey = readSecret(account.apiKey, CHANNEL_SECRET);
  return apiKey ? { apiKey } : null;
}

/** Remembers what the provider said about the account itself. A refused message or number says nothing about it. */
export async function noteAccount(workspaceId: string, problem: Problem | null): Promise<void> {
  if (problem && !["key", "balance", "setup"].includes(problem.kind)) return;
  await workspaceDb(workspaceId).channelAccount.updateMany({
    where: { workspaceId },
    data: { problem: problem?.kind ?? null, problemText: problem?.text.slice(0, 300) ?? null },
  });
  if (problem) await noteRefused(workspaceId, CHANNEL_HEALTH, new Date(), problem.text);
  else await noteWorked(workspaceId, CHANNEL_HEALTH);
}

/** Where a conversation is answered: the phone number, or the id WhatsApp gives someone who hides it. */
export const lineKey = (numberId: string, address: string) => `line:${numberId}:${address}`;
export const answerAddress = (ticket: { requesterPhone: string | null; visitorKey: string | null }): string | null =>
  ticket.requesterPhone ?? ticket.visitorKey?.split(":").slice(2).join(":") ?? null;

/** The number a message goes out from: the named one, or the first of the channel that can send. */
export async function sendingNumber(workspaceId: string, channel: Channel, id?: string | null): Promise<ChannelNumber | null> {
  return workspaceDb(workspaceId).channelNumber.findFirst({
    where: { channel, state: "ready", ...(id ? { id } : {}) },
    orderBy: { createdAt: "asc" },
  });
}
