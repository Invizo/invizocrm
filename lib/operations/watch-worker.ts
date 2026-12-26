import { systemDb } from "@/lib/db";
import { SILENT_AFTER } from "@/lib/operations/health";
import { reasonOf } from "@/lib/operations/log";
import { tellAdmins } from "@/lib/records/tell-admins";

/** False when the worker gave no sign for a while. True on a new installation, where it has not run yet. */
export async function workerAlive(now = new Date()): Promise<boolean> {
  const row = await systemDb().partHealth.findUnique({ where: { name: "worker" } });
  return !row?.lastOkAt || now.getTime() - row.lastOkAt.getTime() < SILENT_AFTER;
}

/** The worker cannot say that it is gone, so the app does: in its log, and once a day to every admin. */
export async function watchWorker(now = new Date()): Promise<boolean> {
  if (await workerAlive(now)) return true;
  console.error(`${now.toISOString()} The worker gives no sign. Nothing is sent or received until it runs again.`);
  const workspaces = await systemDb().workspace.findMany({ select: { id: true } });
  for (const { id } of workspaces)
    try {
      await tellAdmins(id, "worker_silent", { type: "installation", id: "worker", label: "worker" }, 24 * 60);
    } catch (error) {
      // A workspace that is deleted right now must not keep the others from hearing it.
      console.error(`Worker check, workspace ${id}: ${reasonOf(error)}`);
    }
  return false;
}

export function keepWatch(): void {
  const look = () => void watchWorker().catch((error: unknown) => console.error(`Worker check: ${reasonOf(error)}`));
  // A computer that slept wakes both up at once: the worker writes its sign before this looks again.
  setInterval(look, SILENT_AFTER).unref();
}
