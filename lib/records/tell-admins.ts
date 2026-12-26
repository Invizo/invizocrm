import { workspaceTx } from "@/lib/db";
import { SYSTEM_ACTOR } from "@/lib/history/record";
import { notify, type NotificationRow } from "@/lib/records/notifications";

/**
 * Tells the admins of a workspace that something needs them. With `quietMinutes` the same thing is said once in that
 * time, so fifty failures make one notification.
 */
export async function tellAdmins(
  workspaceId: string,
  kind: NotificationRow["kind"],
  about: { type: string; id: string; label: string },
  quietMinutes = 0,
): Promise<void> {
  await workspaceTx(workspaceId, async (db) => {
    if (quietMinutes) {
      const since = new Date(Date.now() - quietMinutes * 60_000);
      const where = { kind, recordType: about.type, recordId: about.id, createdAt: { gt: since } };
      if (await db.notification.findFirst({ where })) return;
    }
    const admins = await db.membership.findMany({ where: { kind: "ADMIN", deactivatedAt: null }, select: { userId: true } });
    await notify(
      db,
      workspaceId,
      SYSTEM_ACTOR,
      admins.map((admin) => admin.userId),
      kind,
      { recordType: about.type, recordId: about.id, label: about.label },
    );
  });
}
