import type { Job } from "bullmq";
import { systemDb, workspaceDb } from "@/lib/db";
import { tellAdmins } from "@/lib/records/tell-admins";
import { jobQueue, QUEUE_NAME } from "@/lib/queue/jobs";

const MAX_ERROR = 1_000;

/** Lists a job after its last attempt failed. Earlier failures are retried by the queue and not listed. */
export async function recordFailure(job: Job, error: Error, queue = QUEUE_NAME): Promise<boolean> {
  if (job.attemptsMade < (job.opts.attempts ?? 1)) return false;
  const workspaceId = typeof job.data?.workspaceId === "string" ? job.data.workspaceId : null;
  const failure = {
    name: job.name,
    data: job.data ?? {},
    error: error.message.slice(0, MAX_ERROR),
    attempts: job.attemptsMade,
    failedAt: new Date(),
    resolvedAt: null,
  };
  const jobId = String(job.id);
  await systemDb().failedJob.upsert({
    where: { queue_jobId: { queue, jobId } },
    create: { queue, jobId, workspaceId, ...failure },
    update: failure,
  });
  // The same kind of work failing over and over is one message a day.
  if (workspaceId) await tellAdmins(workspaceId, "jobs_failed", { type: "jobs", id: job.name, label: failure.error }, 1440);
  return true;
}

export type FailedGroup = { name: string; error: string; count: number; lastAt: Date };

/** One cause is one line, however often it struck. */
export async function listFailedJobs(workspaceId: string): Promise<FailedGroup[]> {
  const groups = await workspaceDb(workspaceId).failedJob.groupBy({
    by: ["name", "error"],
    where: { workspaceId, resolvedAt: null },
    _count: { _all: true },
    _max: { failedAt: true },
    orderBy: { _max: { failedAt: "desc" } },
    take: 100,
  });
  return groups.map(({ name, error, _count, _max }) => ({ name, error, count: _count._all, lastAt: _max.failedAt! }));
}

type Cause = { name: string; error: string };

/** Queues all work of one cause again. Each entry leaves the list first, so two clicks do not run it twice. */
export async function retryFailedJobs(workspaceId: string, { name, error }: Cause): Promise<number> {
  const db = workspaceDb(workspaceId);
  let count = 0;
  for (const entry of await db.failedJob.findMany({ where: { workspaceId, name, error, resolvedAt: null, queue: QUEUE_NAME } })) {
    if (!(await resolve(workspaceId, { id: entry.id }))) continue;
    try {
      await jobQueue().add(entry.name, entry.data);
    } catch (error) {
      await db.failedJob.updateMany({ where: { id: entry.id }, data: { resolvedAt: null } });
      throw error;
    }
    count += 1;
  }
  return count;
}

export const dismissFailedJobs = (workspaceId: string, { name, error }: Cause): Promise<number> =>
  resolve(workspaceId, { name, error });

async function resolve(workspaceId: string, where: Partial<Cause> & { id?: string }): Promise<number> {
  const { count } = await workspaceDb(workspaceId).failedJob.updateMany({
    where: { workspaceId, ...where, resolvedAt: null },
    data: { resolvedAt: new Date() },
  });
  return count;
}
