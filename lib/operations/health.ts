import type { CrmContext } from "@/lib/access/context";
import { systemDb, workspaceDb } from "@/lib/db";
import { storageAnswers } from "@/lib/files/storage";
import { readServices, type ServiceView } from "@/lib/integrations/services";
import { reasonOf } from "@/lib/operations/log";
import { jobQueue } from "@/lib/queue/jobs";
import { APP_VERSION } from "@/lib/version";

/** The parts every installation needs. The worker writes each minute that it is alive and what it could reach. */
export const PARTS = ["database", "queue", "worker", "storage"] as const;
export type PartName = (typeof PARTS)[number];
export type Part = { name: PartName; ok: boolean; lastOkAt: string | null; lastErrorAt: string | null; lastError: string | null };
/** After this long without a sign of the worker, the page names what stands still. */
export const SILENT_AFTER = 5 * 60_000;
const ANSWER_WITHIN = 5_000;

const inTime = <T>(work: Promise<T>): Promise<T> =>
  Promise.race([
    work,
    new Promise<never>((_, fail) =>
      setTimeout(() => fail(new Error("There was no answer within five seconds.")), ANSWER_WITHIN).unref(),
    ),
  ]);

const CHECKS: Record<Exclude<PartName, "worker">, () => Promise<unknown>> = {
  database: () => systemDb().$queryRaw`SELECT 1`,
  queue: () => jobQueue().getWaitingCount(),
  storage: () => storageAnswers(),
};

async function save(name: PartName, error: string | null, now: Date): Promise<void> {
  const data = error ? { lastErrorAt: now, lastError: error } : { lastOkAt: now };
  await systemDb().partHealth.upsert({ where: { name }, create: { name, ...data }, update: data });
}

/** Run by the worker each minute. A job that arrives proves the queue and the worker; the rest is asked. */
export async function beat(now = new Date()): Promise<void> {
  await save("worker", null, now);
  for (const name of ["database", "queue", "storage"] as const)
    await save(name, await inTime(CHECKS[name]()).then(() => null, reasonOf), now);
}

export type HealthView = {
  version: string;
  parts: Part[];
  /** Jobs waiting to be done, or null while the queue does not answer. */
  waiting: number | null;
  services: ServiceView[];
  failedJobs: number;
  sendingPausedAt: string | null;
  mayResume: boolean;
};

export async function readInstallation(by: CrmContext, now = new Date()): Promise<HealthView> {
  const db = workspaceDb(by.workspaceId);
  const asked = await Promise.all(
    (["database", "queue", "storage"] as const).map(async (name) => ({
      name,
      error: await inTime(CHECKS[name]()).then(() => null, reasonOf),
    })),
  );
  const [rows, services, failedJobs, workspace, waiting] = await Promise.all([
    systemDb().partHealth.findMany(),
    readServices(by),
    db.failedJob.count({ where: { resolvedAt: null } }),
    db.workspace.findUniqueOrThrow({ where: { id: by.workspaceId }, select: { sendingPausedAt: true } }),
    inTime(jobQueue().getWaitingCount()).catch(() => null),
  ]);
  const parts = PARTS.map((name): Part => {
    const row = rows.find((entry) => entry.name === name);
    const check = asked.find((entry) => entry.name === name);
    const ok = check ? !check.error : Boolean(row?.lastOkAt && now.getTime() - row.lastOkAt.getTime() < SILENT_AFTER);
    return {
      ...{ name, ok },
      lastOkAt: (check && !check.error ? now : row?.lastOkAt)?.toISOString() ?? null,
      lastErrorAt: (check?.error ? now : row?.lastErrorAt)?.toISOString() ?? null,
      lastError: check?.error ?? row?.lastError ?? null,
    };
  });
  return {
    ...{ version: APP_VERSION, parts, waiting, services, failedJobs },
    sendingPausedAt: workspace.sendingPausedAt?.toISOString() ?? null,
    mayResume: by.access.admin,
  };
}
