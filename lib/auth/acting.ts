import { verifyPassword } from "better-auth/crypto";
import type { CrmContext, SessionFacts } from "@/lib/access/context";
import { emailLockedMinutes, recordSignInFailure } from "@/lib/auth/lockout";
import { systemDb, workspaceTx } from "@/lib/db";
import { recordChange } from "@/lib/history/record";
import { ApiError, forbidden, invalid, notFound } from "@/lib/http/errors";

export const ACTING_MINUTES = 60;

/**
 * An admin sees the CRM as a regular user of the same workspace. The session stays the admin's own and only carries
 * a marker, so it never becomes a way into the other person's account. `buildContext` checks the marker each time.
 */
export async function logInAs(
  context: CrmContext,
  session: Pick<SessionFacts, "id">,
  targetId: string,
  password: string,
): Promise<void> {
  const { workspaceId, actor, user } = context;
  if (!context.access.admin || context.acting) throw forbidden();
  const minutes = await emailLockedMinutes(user.email);
  if (minutes > 0) throw new ApiError(429, "LOCKED", `Too many attempts. Try again in ${minutes} minutes.`);
  const account = await systemDb().account.findFirst({ where: { userId: user.id, providerId: "credential" } });
  if (!account?.password) throw invalid("Your account has no password here. Choose one under Forgot password first.");
  if (!(await verifyPassword({ hash: account.password, password }))) {
    await recordSignInFailure(user.email);
    throw invalid("This password is not right.", { password: "This password is not right." });
  }
  await workspaceTx(workspaceId, async (tx) => {
    const target = await tx.membership.findFirst({
      where: { userId: targetId, deactivatedAt: null },
      include: { user: { select: { name: true } } },
    });
    if (!target) throw notFound("This person");
    if (target.kind === "ADMIN") throw forbidden("You cannot log in as another admin.");
    await recordChange(tx, workspaceId, actor, "logged_in_as", { type: "person", id: targetId, label: target.user.name });
  });
  await systemDb().session.updateMany({
    where: { id: session.id, userId: user.id },
    data: { actingAsId: targetId, actingUntil: new Date(Date.now() + ACTING_MINUTES * 60_000), workspaceId },
  });
}

export async function stopActing(session: Pick<SessionFacts, "id">): Promise<void> {
  await systemDb().session.updateMany({ where: { id: session.id }, data: { actingAsId: null, actingUntil: null } });
}
