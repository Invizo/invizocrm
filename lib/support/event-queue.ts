import type { Queue } from "bullmq";
import { jobQueue } from "@/lib/queue/jobs";

/** One job per delivery row, tried five times with growing pauses. */
export const EVENT_DELIVERY_ATTEMPTS = 5;

/** The pause before the first try again; it doubles each time. */
export const EVENT_RETRY_MS = 30_000;
/** When try number `attempt` has failed, the next one is due after this long. */
export const retryAfterMs = (attempt: number) => EVENT_RETRY_MS * 2 ** (attempt - 1);

/** The same delivery is queued once. `again` counts how often a person sent it again, each time as a job of its own. */
export async function enqueueEventDelivery(
  delivery: { id: string; workspaceId: string },
  delay?: number,
  again = 0,
  q: Pick<Queue, "add"> = jobQueue(),
) {
  await q.add(
    "support.event",
    { workspaceId: delivery.workspaceId, deliveryId: delivery.id },
    {
      jobId: again ? `event-${delivery.id}-${again}` : `event-${delivery.id}`,
      delay,
      attempts: EVENT_DELIVERY_ATTEMPTS,
      backoff: { type: "exponential", delay: EVENT_RETRY_MS },
    },
  );
}
