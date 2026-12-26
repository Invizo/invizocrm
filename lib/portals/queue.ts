import { enqueue } from "@/lib/queue/jobs";

/** Saves of a few seconds make one run, which starts after the last of them. */
const TOGETHER = 4_000;

export async function portalsLater(workspaceId: string, now = Date.now()): Promise<void> {
  const slot = Math.floor(now / TOGETHER);
  await enqueue(
    "portals.sync",
    { workspaceId },
    { jobId: `portals-${workspaceId}-${slot}`, delay: (slot + 1) * TOGETHER - now + 500, attempts: 1 },
  );
}
