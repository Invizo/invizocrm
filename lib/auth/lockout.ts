import { systemDb } from "@/lib/db";
import { hashEmail } from "@/lib/auth/tokens";

/** Five failures within 15 minutes lock an email for 15 minutes. Unknown emails lock the same way. */
export const MAX_FAILURES = 5;
export const WINDOW_MINUTES = 15;
const WINDOW = WINDOW_MINUTES * 60_000;

/** Minutes until the next attempt is allowed, or 0. `failures` are newest first. */
export function lockedMinutes(failures: Date[], now: Date): number {
  if (failures.length < MAX_FAILURES) return 0;
  const newest = failures[0].getTime();
  const oldest = failures[MAX_FAILURES - 1].getTime();
  const until = newest + WINDOW;
  return newest - oldest <= WINDOW && until > now.getTime() ? Math.ceil((until - now.getTime()) / 60_000) : 0;
}

export async function emailLockedMinutes(email: string, now = new Date()): Promise<number> {
  const rows = await systemDb().signInFailure.findMany({
    where: { emailHash: hashEmail(email), createdAt: { gte: new Date(now.getTime() - 2 * WINDOW) } },
    orderBy: { createdAt: "desc" },
    take: MAX_FAILURES,
  });
  return lockedMinutes(
    rows.map((row) => row.createdAt),
    now,
  );
}

export async function recordSignInFailure(email: string): Promise<void> {
  await systemDb().signInFailure.create({ data: { emailHash: hashEmail(email) } });
}

export async function clearSignInFailures(email: string): Promise<void> {
  await systemDb().signInFailure.deleteMany({ where: { emailHash: hashEmail(email) } });
}

/** Daily: rows that no longer matter for any lock. */
export async function cleanSignInFailures(now = new Date()): Promise<void> {
  await systemDb().signInFailure.deleteMany({ where: { createdAt: { lt: new Date(now.getTime() - 86_400_000) } } });
}
