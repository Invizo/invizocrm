import { Worker, type Job } from "bullmq";
import type { Handlers } from "./handlers";
import { reasonOf } from "@/lib/operations/log";
import { recordFailure } from "@/lib/queue/failed";
import { QUEUE_NAME, type JobName } from "@/lib/queue/jobs";
import { queueConnection } from "@/lib/queue/redis";

/** Starts taking jobs. A job without a handler fails and shows up in the failed list instead of vanishing. */
export function startWorker(handlers: Partial<Handlers>, queueName = QUEUE_NAME): Worker {
  const worker = new Worker(
    queueName,
    async (job: Job) => {
      const handler = handlers[job.name as JobName] as ((data: unknown, attempt: number) => Promise<unknown>) | undefined;
      if (!handler) throw new Error(`No handler for the job "${job.name}".`);
      await handler(job.data, job.attemptsMade + 1);
    },
    { connection: queueConnection(), concurrency: 5 },
  );
  worker.on("failed", (job, error) => {
    if (!job) return;
    recordFailure(job, error, queueName)
      .then(
        (final) =>
          final && console.error(`Job ${job.name} (${job.id}) failed after ${job.attemptsMade} attempts: ${reasonOf(error)}`),
      )
      .catch((problem: Error) => console.error(`Could not list the failed job ${job.id}: ${reasonOf(problem)}`));
  });
  worker.on("error", (error) => console.error(`Worker: ${error.message}`));
  return worker;
}
