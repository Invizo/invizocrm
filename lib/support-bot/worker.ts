import { systemDb } from "@/lib/db";
import { sendingPaused } from "@/lib/operations/pause";
import type { JobData } from "@/lib/queue/jobs";
import { enqueueUrlRead, ReadQueueFullError, URL_STALE_DAYS } from "@/lib/support-bot/queue";
import { readUrlSource } from "@/lib/support-bot/url-source";
import { runPendingTranslations } from "@/lib/support/ticket-translation";

/** Web pages the chatbot learned from that are due to be read again, over all workspaces. */
export async function staleUrlSources(now = new Date()) {
  const cutoff = new Date(now.getTime() - URL_STALE_DAYS * 86_400_000);
  return systemDb().botSource.findMany({
    where: { kind: "URL", OR: [{ lastReadAt: null }, { lastReadAt: { lt: cutoff } }] },
    select: { id: true, workspaceId: true, websiteId: true },
  });
}

/** Brings back conversations whose snooze time has passed and tells whoever was holding each one. */
export async function wakeSnoozedJob(now = new Date()) {
  const { wakeSnoozed } = await import("@/lib/support/tickets");
  const { notifyUnsnoozed } = await import("@/lib/support/notifications");
  const woken = await wakeSnoozed(now);
  for (const ticket of woken) await notifyUnsnoozed({ ...ticket, ticketId: ticket.id });
  return { woken: woken.length };
}

async function rereadStale() {
  const stale = await staleUrlSources();
  for (const source of stale) {
    // A workspace at its limit is picked up on the next daily pass.
    await enqueueUrlRead({ workspaceId: source.workspaceId, websiteId: source.websiteId, sourceId: source.id }).catch((error) => {
      if (!(error instanceof ReadQueueFullError)) throw error;
    });
  }
  return { queued: stale.length };
}

/** Handlers of the support jobs, joined to the others in `apps/worker/handlers.ts`. Heavy modules load on first use. */
export const supportHandlers = {
  "support.read-url": ({ workspaceId, websiteId, sourceId }: JobData["support.read-url"]) =>
    readUrlSource({ workspaceId, websiteId }, sourceId),
  "support.reread": rereadStale,
  "support.translate": ({ workspaceId, websiteId, ticketId }: JobData["support.translate"]) =>
    runPendingTranslations({ workspaceId, websiteId }, ticketId),
  "support.alert": async ({ workspaceId, websiteId, ticketId, event }: JobData["support.alert"]) =>
    (await import("@/lib/support/conversation-alerts")).sendConversationAlert({ workspaceId, websiteId }, ticketId, event),
  "support.summarize": async ({ workspaceId, websiteId, ticketId }: JobData["support.summarize"]) =>
    (await import("@/lib/support-bot/assist")).summarizeAtHandoff({ workspaceId, websiteId }, ticketId),
  "support.away-email": async (data: JobData["support.away-email"], attempt: number) =>
    (await import("@/lib/support/away-email")).sendAwayEmail(data, attempt),
  "support.review": async () => (await import("@/lib/support-bot/review")).pickWeekly(),
  "support.recheck": async ({ workspaceId, websiteId }: JobData["support.recheck"]) =>
    (await import("@/lib/support-bot/review")).askAgain({ workspaceId, websiteId }),
  "support.wake": () => wakeSnoozedJob(),
  "support.actions-clean": async () => (await import("@/lib/support-bot/actions/runs")).cleanupActionRuns(),
  "support.event": async ({ workspaceId, deliveryId }: JobData["support.event"], attempt: number) =>
    // Paused deliveries stay pending; the minute-by-minute check sends them once sending is on again.
    !(await sendingPaused(workspaceId)) &&
    (await import("@/lib/support/event-delivery")).processEventDelivery(deliveryId, attempt),
  "support.events-clean": async () => {
    await (await import("@/lib/support/visitor-clean")).cleanupVisitors();
    return (await import("@/lib/support/event-delivery")).cleanupDeliveries();
  },
};
