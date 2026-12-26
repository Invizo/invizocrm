import type { Queue } from "bullmq";
import { jobQueue, type AlertEvent } from "@/lib/queue/jobs";

/** Support work that runs in the background. The handlers are in `worker.ts`. */
export type { AlertEvent };
type WebsiteJob = { workspaceId: string; websiteId: number };
type ConversationJob = WebsiteJob & { ticketId: string };
export type AlertJob = ConversationJob & { event: AlertEvent };

export const URL_STALE_DAYS = 7;
export const MAX_PENDING_READS = 5;

export class ReadQueueFullError extends Error {
  constructor() {
    super("Too many pages are waiting to be read. Try again in a few minutes.");
    this.name = "ReadQueueFullError";
  }
}

type Adding = Pick<Queue, "add">;

/** One job per source at a time; pressing "Read again" twice does not read the page twice. */
export async function enqueueUrlRead(
  data: WebsiteJob & { sourceId: string },
  q: Adding & Partial<Pick<Queue, "getJobs">> = jobQueue(),
) {
  const jobId = `read-url-${data.sourceId}`;
  // One workspace cannot fill the queue and hold up the others' pages.
  if (q.getJobs) {
    const pending = await q.getJobs(["waiting", "active", "delayed"]);
    const mine = pending.filter(
      (job) => job?.name === "support.read-url" && job.data.workspaceId === data.workspaceId && job.id !== jobId,
    ).length;
    if (mine >= MAX_PENDING_READS) throw new ReadQueueFullError();
  }
  await q.add("support.read-url", data, { jobId, attempts: 1 });
}

/** Without a fixed job id: a message arriving while an earlier job runs needs a job of its own. */
export async function enqueueTranslation(data: ConversationJob, q: Adding = jobQueue()) {
  await q.add("support.translate", data, { attempts: 5, backoff: { type: "fixed", delay: 5000 } });
}

export const ALERT_DELAY_MS = 5000;
export const alertJobId = (data: Pick<AlertJob, "ticketId" | "event">) => `alert-${data.event}-${data.ticketId}`;

/**
 * One job per conversation and event while it is waiting. The short delay lets a flow store the visitor's first words.
 * A finished job is removed, so a failed send can be queued again; who was already emailed is kept in the database.
 */
export async function enqueueAlert(data: AlertJob, q: Adding = jobQueue()) {
  await q.add("support.alert", data, {
    jobId: alertJobId(data),
    delay: ALERT_DELAY_MS,
    attempts: 5,
    backoff: { type: "exponential", delay: 30_000 },
    removeOnFail: true,
  });
}

/** A summary for the team when the chatbot hands a conversation to a person. One job per conversation while it waits. */
export async function enqueueSummary(data: ConversationJob, q: Adding = jobQueue()) {
  await q.add("support.summarize", data, { jobId: `summarize-${data.ticketId}`, delay: ALERT_DELAY_MS, removeOnFail: true });
}

/** The kept questions are asked again soon after a source changed. Several changes in a row make one run. */
export async function enqueueRecheck(data: WebsiteJob, q: Adding = jobQueue()) {
  const jobId = `recheck-${data.websiteId}`;
  await q.add("support.recheck", data, { jobId, delay: 20_000, attempts: 1, removeOnComplete: true, removeOnFail: true });
}
