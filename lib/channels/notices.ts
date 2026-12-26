import { checkSignature, readEvent, SIGNATURE_HEADER, TIMESTAMP_HEADER } from "@/lib/channels/telnyx";
import type { ChannelEvent } from "@/lib/channels/types";
import { systemDb, workspaceDb } from "@/lib/db";
import { enqueue } from "@/lib/queue/jobs";
import { decrypt, seal } from "@/lib/security/encrypt";

/**
 * The provider calls us for every message and every change of a delivery. The address only checks who calls, writes the
 * notice down and answers. The worker does the rest, so a slow moment never makes the provider give up.
 */

const PURPOSE = "channel-notice";

/** Writes notices down, each event once. Returns how many were new. */
export async function keepNotices(workspaceId: string, events: ChannelEvent[]): Promise<number> {
  const wanted = events.filter((event) => event.kind !== "ignored");
  if (!wanted.length) return 0;
  const { count } = await workspaceDb(workspaceId).channelNotice.createMany({
    data: wanted.map((event) => ({
      workspaceId,
      eventId: event.eventId,
      payload: seal(JSON.stringify(event), PURPOSE),
    })),
    skipDuplicates: true,
  });
  if (count)
    enqueue("channels.receive", { workspaceId }, { attempts: 1 }).catch((error: unknown) =>
      // The regular check finds it.
      console.warn("[channels] could not wake the worker", error instanceof Error ? error.message : ""),
    );
  return count;
}

export function openNotice(payload: string): ChannelEvent {
  const event = JSON.parse(decrypt(payload, PURPOSE)) as ChannelEvent & { at: string | Date };
  return { ...event, at: new Date(event.at) };
}

/** False when the call is not from the provider account this address belongs to. */
export async function takeChannelNotice(token: string, raw: string, headers: Headers): Promise<boolean> {
  const account = await systemDb().channelAccount.findUnique({ where: { hookToken: token } });
  if (!account) return false;
  const checked = checkSignature({
    body: raw,
    signature: headers.get(SIGNATURE_HEADER),
    timestamp: headers.get(TIMESTAMP_HEADER),
    publicKey: account.publicKey,
  });
  if (!checked.ok) return false;
  const event = readEvent((JSON.parse(raw) as { data?: unknown }).data);
  const { workspaceId } = account;
  // Once a minute is enough to show that notices arrive.
  if (!account.lastNoticeAt || Date.now() - account.lastNoticeAt.getTime() > 60_000)
    await workspaceDb(workspaceId).channelAccount.updateMany({ where: { workspaceId }, data: { lastNoticeAt: new Date() } });
  if (event) await keepNotices(workspaceId, [event]);
  return true;
}
