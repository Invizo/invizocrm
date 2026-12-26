/** Emails everyone who manages support in a workspace, for example when something was paused and needs their attention. */
import { workspaceDb } from "@/lib/db";
import { mailBody } from "@/lib/mail/layout";
import { queueStaffMail, type QueueStaffMail } from "@/lib/outbox/queue";
import { appAddress } from "@/lib/settings/address";
import { levelOfMember } from "@/lib/support/permissions";
import { supportPeople } from "@/lib/support/websites";

export type ManagerEmail = { subject: string; paragraphs: string[]; action: { label: string; path: string } };

/** A failed email is logged and never stops the work that asked for it. */
export async function emailSupportManagers(
  workspaceId: string,
  email: ManagerEmail,
  send: QueueStaffMail = queueStaffMail("notice"),
) {
  const members = await workspaceDb(workspaceId).membership.findMany({
    where: supportPeople(workspaceId),
    select: { kind: true, supportLevel: true, user: { select: { email: true } } },
  });
  const { html, text } = mailBody({
    title: email.subject,
    paragraphs: email.paragraphs,
    action: { label: email.action.label, url: appAddress(email.action.path) },
    footer: "You get this because you manage Support in this workspace.",
  });
  for (const member of members) {
    if (levelOfMember(member) !== "manager") continue;
    await send({ to: member.user.email, subject: email.subject, html, text }, workspaceId).catch((error: unknown) => {
      console.warn("[support] could not email a manager", {
        workspaceId,
        error: error instanceof Error ? error.message : "unknown",
      });
    });
  }
}
