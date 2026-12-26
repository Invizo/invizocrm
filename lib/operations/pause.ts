import type { CrmContext } from "@/lib/access/context";
import { systemDb, workspaceDb, workspaceTx } from "@/lib/db";
import { recordChange } from "@/lib/history/record";
import { forbidden } from "@/lib/http/errors";
import { wakeOutbox } from "@/lib/outbox/queue";

/**
 * A copy of a workspace must not write to people the original already wrote to. After a restore or a load everything
 * that waited is cancelled, and nothing new leaves until an admin turns sending on. Sign-in mails still go.
 */
export async function sendingPaused(workspaceId: string): Promise<boolean> {
  const row = await workspaceDb(workspaceId).workspace.findUnique({
    where: { id: workspaceId },
    select: { sendingPausedAt: true },
  });
  return Boolean(row?.sendingPausedAt);
}

/** For the scripts: all workspaces of this installation. */
export async function pauseAll(now = new Date()): Promise<{ workspaces: number; cancelled: number }> {
  return systemDb().$transaction(async (db) => {
    const { count: workspaces } = await db.workspace.updateMany({ data: { sendingPausedAt: now } });
    const restored = {
      errorCode: "restored",
      error: "It was waiting when the backup was made, so it may have been sent already.",
    };
    const { count: cancelled } = await db.outboxMessage.updateMany({
      where: { status: { in: ["QUEUED", "HELD", "SENDING"] } },
      data: { status: "CANCELLED", payload: null, claimedAt: null, ...restored },
    });
    await db.supportEventDelivery.updateMany({
      where: { status: "pending" },
      data: { status: "blocked", nextTryAt: null, lastError: restored.error },
    });
    return { workspaces, cancelled };
  });
}

export async function resumeSending(by: CrmContext): Promise<void> {
  if (!by.access.admin) throw forbidden();
  await workspaceTx(by.workspaceId, async (db) => {
    const { count } = await db.workspace.updateMany({
      where: { id: by.workspaceId, sendingPausedAt: { not: null } },
      data: { sendingPausedAt: null },
    });
    if (count)
      await recordChange(
        db,
        by.workspaceId,
        by.actor,
        "settings",
        { type: "workspace", id: by.workspaceId, label: "Sending" },
        { sending: { from: "paused", to: "on" } },
      );
  });
  wakeOutbox(by.workspaceId);
}
