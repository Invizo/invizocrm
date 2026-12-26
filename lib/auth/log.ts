import type { SignInMethod } from "@prisma/client";
import { systemDb, type WorkspaceDb } from "@/lib/db";
import { mayComeFrom, rulesOf } from "@/lib/auth/rules";
import { addressOf } from "@/lib/security/rate-limit";

export type Outcome = "ok" | "wrong_password" | "wrong_code" | "locked" | "address" | "deactivated" | "company_only";
export const LOG_DAYS = 90;

/** Writes one line in each workspace the person belongs to, or only in the one that a company sign-in is for. */
export async function logSignIn(
  userId: string,
  method: SignInMethod,
  outcome: Outcome,
  headers: Headers | undefined,
  onlyWorkspaceId?: string | null,
): Promise<void> {
  const members = await systemDb().membership.findMany({
    where: { userId, workspaceId: onlyWorkspaceId ?? undefined },
    include: { workspace: { include: { signInRules: true, companySignIn: true } } },
  });
  const ipAddress = headers ? addressOf(headers) : null;
  // Someone who keeps trying fills the log once per quarter of an hour, not once per request.
  if (outcome === "locked" || outcome === "address") {
    const since = new Date(Date.now() - 15 * 60_000);
    if (await systemDb().signInEntry.findFirst({ where: { userId, outcome, ipAddress, createdAt: { gt: since } } })) return;
  }
  await systemDb().signInEntry.createMany({
    data: members.map((member) => {
      const { signInRules, companySignIn } = member.workspace;
      const companyOnly =
        method === "PASSWORD" && member.kind !== "ADMIN" && companySignIn?.enabled && companySignIn.adminsOnlyPassword;
      const entered: Outcome = member.deactivatedAt
        ? "deactivated"
        : companyOnly
          ? "company_only"
          : mayComeFrom(rulesOf(signInRules), userId, ipAddress)
            ? "ok"
            : "address";
      return {
        workspaceId: member.workspaceId,
        userId,
        method,
        outcome: outcome === "ok" ? entered : outcome,
        ipAddress,
        userAgent: headers?.get("user-agent")?.slice(0, 300) ?? null,
      };
    }),
  });
}

export type SignInRow = {
  id: string;
  at: string;
  person: string;
  personId: string;
  method: SignInMethod;
  outcome: string;
  address: string | null;
  browser: string | null;
};
const PAGE = 50;

export async function readSignIns(
  db: WorkspaceDb,
  filter: { personId?: string; failed?: boolean; before?: string },
): Promise<{ entries: SignInRow[]; more: boolean }> {
  const found = await db.signInEntry.findMany({
    where: { userId: filter.personId || undefined, outcome: filter.failed ? { not: "ok" } : undefined },
    include: { user: { select: { name: true } } },
    orderBy: [{ createdAt: "desc" }, { id: "desc" }],
    take: PAGE + 1,
    ...(filter.before && { cursor: { id: filter.before }, skip: 1 }),
  });
  return {
    entries: found.slice(0, PAGE).map((entry) => ({
      id: entry.id,
      at: entry.createdAt.toISOString(),
      person: entry.user.name,
      personId: entry.userId,
      method: entry.method,
      outcome: entry.outcome,
      address: entry.ipAddress,
      browser: entry.userAgent,
    })),
    more: found.length > PAGE,
  };
}

export async function cleanSignInLog(now = new Date()): Promise<void> {
  await systemDb().signInEntry.deleteMany({ where: { createdAt: { lt: new Date(now.getTime() - LOG_DAYS * 86_400_000) } } });
}
