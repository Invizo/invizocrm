import { systemDb } from "@/lib/db";
import { settings } from "@/lib/settings/env";

/** Every person of the demo has an address under this name, which can never receive email. */
export const DEMO_DOMAIN = "demo.invalid";
export class DemoDatabaseError extends Error {}

/**
 * Demo mode deletes workspaces, so it never starts on a database that somebody works with. The other way round, a normal
 * installation does not start on the database of a demo, where strangers have accounts.
 */
export async function checkDemoDatabase(demo = settings().DEMO_MODE): Promise<void> {
  const [real, shown, people] = await Promise.all([
    systemDb().workspace.count({ where: { demoUntil: null } }),
    systemDb().workspace.count({ where: { demoUntil: { not: null } } }),
    systemDb().user.count({ where: { NOT: { email: { endsWith: `@${DEMO_DOMAIN}` } } } }),
  ]);
  if (demo && (real > 0 || people > 0))
    throw new DemoDatabaseError(
      "DEMO_MODE is on, but this database has real workspaces or accounts. Demo mode deletes workspaces after a day, so InvizoCRM does not start. Remove DEMO_MODE from .env, or give the demo an empty database of its own. Nothing was changed.",
    );
  if (!demo && shown > 0)
    throw new DemoDatabaseError(
      "This database belongs to a demo that strangers use. Set DEMO_MODE as docs/demo.md says, or use another database. Nothing was changed.",
    );
}

/** Deletes the demo workspaces whose day is over, with their people. A workspace without an end is never touched. */
export async function removeEnded(now = new Date()): Promise<number> {
  if (!settings().DEMO_MODE) return 0;
  const ended = await systemDb().workspace.findMany({
    where: { demoUntil: { lt: now } },
    select: { id: true },
    orderBy: { demoUntil: "asc" },
    take: 50,
  });
  for (const { id } of ended) {
    const members = await systemDb().membership.findMany({ where: { workspaceId: id }, select: { userId: true } });
    // The end is asked for again, so that this statement alone can never delete a real workspace.
    const { count } = await systemDb().workspace.deleteMany({ where: { id, demoUntil: { lt: now } } });
    if (count)
      await systemDb().user.deleteMany({
        where: {
          id: { in: members.map((member) => member.userId) },
          email: { endsWith: `@${DEMO_DOMAIN}` },
          memberships: { none: {} },
        },
      });
  }
  return ended.length;
}
