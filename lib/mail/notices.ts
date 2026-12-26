import { systemDb, workspaceTx } from "@/lib/db";
import { readResendNotice } from "@/lib/mail/resend";
import { MAIL_SECRET } from "@/lib/mail/send";
import { readToSendNotice } from "@/lib/mail/tosend";
import { readSecret } from "@/lib/security/encrypt";

/**
 * What a sending service says after an email left: it arrived, the address does not exist, or the person marked it as
 * spam. The same notice may come twice and in any order. Returns false when it is not from the service.
 */
export async function takeMailNotice(token: string, raw: string, headers: Headers): Promise<boolean> {
  const row = await systemDb().mailService.findUnique({ where: { hookToken: token } });
  const secret = readSecret(row?.hookSecret, MAIL_SECRET);
  if (!row || !secret) return false;
  const notice = row.kind === "resend" ? readResendNotice(raw, headers, secret) : readToSendNotice(raw, headers, secret);
  if (notice === false) return false;
  await workspaceTx(row.workspaceId, async (db) => {
    await db.mailService.updateMany({ where: { id: row.id }, data: { lastNoticeAt: new Date() } });
    if (!notice) return;
    const { workspaceId } = row;
    const sent = notice.providerId ? { workspaceId, providerId: notice.providerId, channel: "EMAIL" as const } : null;
    if (notice.kind === "delivered") {
      if (sent)
        await db.outboxMessage.updateMany({
          where: { ...sent, status: "SENT" },
          data: { status: "DELIVERED", deliveredAt: new Date() },
        });
      return;
    }
    // Only an address this workspace wrote to: one agency's service must not block anything else.
    const known = await db.outboxMessage.findFirst({
      where: sent ?? { workspaceId, toAddress: notice.address },
      select: { id: true },
    });
    if (!known) return;
    await db.blockedAddress.createMany({
      data: [{ workspaceId, channel: "EMAIL", value: notice.address, reason: notice.kind }],
      skipDuplicates: true,
    });
    if (sent && notice.kind === "bounced")
      await db.outboxMessage.updateMany({
        where: { ...sent, status: { in: ["SENT", "DELIVERED"] } },
        data: { status: "FAILED", errorCode: "bounced", error: "This address does not exist." },
      });
  });
  return true;
}
