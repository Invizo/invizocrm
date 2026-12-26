import type { SignInMethod } from "@prisma/client";
import type { CrmContext } from "@/lib/access/context";
import { systemDb, workspaceTx } from "@/lib/db";
import { recordChange } from "@/lib/history/record";
import { notFound } from "@/lib/http/errors";

export type SessionRow = {
  id: string;
  current: boolean;
  person: string;
  personId: string;
  method: SignInMethod;
  address: string | null;
  browser: string | null;
  startedAt: string;
  lastSeenAt: string;
};

/** Sessions of one person everywhere, or of everyone who is working in this workspace. */
type Whose = { userId: string } | { workspaceId: string };
const filter = (whose: Whose) => ("userId" in whose ? { userId: whose.userId } : { workspaceId: whose.workspaceId });

export async function listSessions(whose: Whose, currentId: string | null): Promise<SessionRow[]> {
  const rows = await systemDb().session.findMany({
    where: { ...filter(whose), expiresAt: { gt: new Date() } },
    include: { user: { select: { name: true } } },
    orderBy: { lastSeenAt: "desc" },
    take: 500,
  });
  return rows.map((row) => ({
    id: row.id,
    current: row.id === currentId,
    person: row.user.name,
    personId: row.userId,
    method: row.method,
    address: row.ipAddress || null,
    browser: row.userAgent || null,
    startedAt: row.createdAt.toISOString(),
    lastSeenAt: row.lastSeenAt.toISOString(),
  }));
}

export async function endSession(whose: Whose, id: string): Promise<{ userId: string; name: string }> {
  const row = await systemDb().session.findFirst({
    where: { ...filter(whose), id },
    include: { user: { select: { name: true } } },
  });
  if (!row) throw notFound("This session");
  await systemDb().session.deleteMany({ where: { id } });
  return { userId: row.userId, name: row.user.name };
}

/** An admin ends someone's session. */
export async function endSessionAsAdmin(by: Pick<CrmContext, "workspaceId" | "actor">, id: string): Promise<void> {
  const ended = await endSession({ workspaceId: by.workspaceId }, id);
  await workspaceTx(by.workspaceId, (tx) =>
    recordChange(tx, by.workspaceId, by.actor, "session_ended", { type: "person", id: ended.userId, label: ended.name }),
  );
}

/** Daily: sessions, links and codes that have run out. */
export async function cleanSessions(now = new Date()): Promise<void> {
  await systemDb().session.deleteMany({ where: { expiresAt: { lt: now } } });
  await systemDb().verification.deleteMany({ where: { expiresAt: { lt: new Date(now.getTime() - 86_400_000) } } });
}
