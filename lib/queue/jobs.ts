import { Queue, type JobsOptions } from "bullmq";
import type { Guest } from "@/lib/calendar/guests";
import { queueConnection } from "@/lib/queue/redis";

type WebsiteJob = { workspaceId: string; websiteId: number };
type ConversationJob = WebsiteJob & { ticketId: string };
/** The two moments the team is emailed about a conversation. */
export type AlertEvent = "new" | "handover";

/**
 * Background work. Each job has a name and data here, and a handler in apps/worker/handlers.ts.
 * Jobs that belong to a workspace carry its id, so a failure is listed in that workspace's settings.
 */
export type JobData = {
  "file.process": { workspaceId: string; fileId: string };
  "files.clean": Record<string, never>;
  "sign-in.clean": Record<string, never>;
  "event.mail": { workspaceId: string; eventId: string; guest: Guest; kind: "booked" | "moved" | "cancelled" };
  "events.remind": Record<string, never>;
  "event.reminder": { workspaceId: string; reminderId: string };
  "offers.check": Record<string, never>;
  "apps.calls-clean": Record<string, never>;
  "match.run": { workspaceId: string; propertyId?: string; requestId?: string };
  "support.read-url": WebsiteJob & { sourceId: string };
  "support.reread": Record<string, never>;
  "support.translate": ConversationJob;
  "support.alert": ConversationJob & { event: AlertEvent };
  "support.summarize": ConversationJob;
  "support.away-email": ConversationJob & { since: string };
  "support.review": Record<string, never>;
  "support.recheck": WebsiteJob;
  "support.wake": Record<string, never>;
  "support.actions-clean": Record<string, never>;
  "support.event": { workspaceId: string; deliveryId: string };
  "support.events-clean": Record<string, never>;
  "webhooks.sweep": Record<string, never>;
  "outbox.run": { workspaceId: string };
  "outbox.sweep": Record<string, never>;
  /** Works through what the messaging provider has sent us. */
  "channels.receive": { workspaceId: string };
  "channels.sweep": Record<string, never>;
  /** Missed messages, balance, numbers and templates of one workspace. */
  "channels.check": { workspaceId: string };
  /** Signals and waiting steps of one workspace's rules. */
  "rules.run": { workspaceId: string };
  /** Rules that follow the clock, and everything a lost job left waiting. */
  "rules.sweep": Record<string, never>;
  /** Enquiries of one workspace that are written down and not read yet. */
  "intake.read": { workspaceId: string };
  "intake.sweep": Record<string, never>;
  "intake.clean": Record<string, never>;
  "listings.run": { workspaceId: string; sourceId: string; force?: boolean; stored?: boolean; byName?: string };
  "listings.photos": { workspaceId: string; sourceId: string };
  "listings.sweep": Record<string, never>;
  "listings.clean": Record<string, never>;
  /** Brings the portals of one workspace, or all, up to what is saved here. */
  "portals.sync": { workspaceId?: string };
  "portals.compare": Record<string, never>;
  /** One stretch of an import from EspoCRM. It asks for the next stretch itself. */
  "moves.espo": { workspaceId: string; runId: string };
  "moves.sweep": Record<string, never>;
  "demo.clean": Record<string, never>;
  /** One person's outside calendars and their events here. */
  "calendar.sync": { workspaceId: string; userId: string };
  "calendar.sweep": Record<string, never>;
  /** New mail of one connected mailbox. */
  "mailbox.sync": { workspaceId: string; mailboxId: string };
  "mailbox.sweep": Record<string, never>;
  "results.summary": Record<string, never>;
  "health.check": Record<string, never>;
  "retention.run": Record<string, never>;
};
export type JobName = keyof JobData;

export const QUEUE_NAME = "invizo";
export const JOB_ATTEMPTS = 5;

const defaults: JobsOptions = {
  attempts: JOB_ATTEMPTS,
  // 5 s, 10 s, 20 s, 40 s between attempts.
  backoff: { type: "exponential", delay: 5_000 },
  removeOnComplete: true,
  // The failed-jobs list in the database is the record; Redis keeps a copy for a week for debugging.
  removeOnFail: { age: 7 * 86_400 },
};

let queue: Queue | undefined;

export function jobQueue(): Queue {
  queue ??= new Queue(QUEUE_NAME, { connection: queueConnection(), defaultJobOptions: defaults });
  return queue;
}

export async function enqueue<N extends JobName>(name: N, data: JobData[N], options?: JobsOptions): Promise<void> {
  await jobQueue().add(name, data, options);
}

export async function closeQueue(): Promise<void> {
  const open = queue;
  queue = undefined;
  await open?.close();
}
