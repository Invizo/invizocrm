// Kept apart from conversation-alerts.ts: the chat and flow paths import this, and it holds no mail library.
import type { AlertEvent } from "@/lib/queue/jobs";
import type { AlertJob } from "@/lib/support-bot/queue";
import { isTestRun } from "@/lib/settings/env";

const ENQUEUE_WAIT_MS = 1500;

export type AlertQueueDeps = { enqueueAlert?: (data: AlertJob) => Promise<unknown> };

let override: ((data: AlertJob) => Promise<unknown>) | null = null;
/** Tests of the chat and flow paths replace the queue here, so they need no Redis. Null puts the real one back. */
export function setAlertEnqueue(fn: ((data: AlertJob) => Promise<unknown>) | null) {
  override = fn;
}

async function addJob(data: AlertJob) {
  if (override) return void (await override(data));
  const { enqueueAlert } = await import("@/lib/support-bot/queue");
  await enqueueAlert(data);
}

/**
 * Asks the worker to email the team about a conversation. It never throws and never waits long: the visitor's message
 * is already stored, and the inbox shows it whether or not the email goes out.
 */
export async function queueConversationAlert(
  tenant: { workspaceId: string; websiteId: number },
  ticketId: string,
  event: AlertEvent,
  deps: AlertQueueDeps = {},
) {
  // The database tests of chat and flows start conversations by the hundred; they must not need Redis.
  if (isTestRun && !override && !deps.enqueueAlert) return false;
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    const job = { workspaceId: tenant.workspaceId, websiteId: tenant.websiteId, ticketId, event };
    await Promise.race([
      (deps.enqueueAlert ?? addJob)(job),
      new Promise((_, reject) => {
        timer = setTimeout(() => reject(new Error("queue timeout")), ENQUEUE_WAIT_MS);
      }),
    ]);
    return true;
  } catch (error) {
    console.error(`[support] could not queue the ${event} alert for ${ticketId}`, error instanceof Error ? error.message : error);
    return false;
  } finally {
    clearTimeout(timer);
  }
}
