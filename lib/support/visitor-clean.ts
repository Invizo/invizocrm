import { systemDb } from "@/lib/db";

const KEEP_DAYS = 30;

/** Opening the chat creates a visitor before anything is written. Those who never wrote or left a detail are removed after a month. */
export async function cleanupVisitors(now = new Date(), workspaceId?: string) {
  const { count } = await systemDb().supportVisitor.deleteMany({
    where: {
      workspaceId,
      createdAt: { lt: new Date(now.getTime() - KEEP_DAYS * 86_400_000) },
      tickets: { none: {} },
      name: null,
      email: null,
      phone: null,
    },
  });
  return { removed: count };
}
