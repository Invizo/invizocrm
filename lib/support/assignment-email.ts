// Server only, and kept apart from notifications.ts: that file is reachable from the inbox's browser bundle, which cannot hold a mail library.
import { workspaceDb } from "@/lib/db";
import { mailBody } from "@/lib/mail/layout";
import type { Mail } from "@/lib/mail/types";
import { queueStaffMail } from "@/lib/outbox/queue";
import { appAddress } from "@/lib/settings/address";
import { notifyAssigned } from "@/lib/support/notifications";
import { formatReference } from "@/lib/support/reference";
import { websiteCode } from "@/lib/support/website-codes";

type Handover = { workspaceId: string; websiteId: number; ticketId: string; assigneeId: string | null; byUserId: string };
type Deps = { send?: (message: Mail) => Promise<unknown> };

/** The visitor's messages stay in the inbox; the email says who handed over what, and links to it. */
async function emailAssignee(input: Handover & { assigneeId: string }, deps: Deps) {
  const db = workspaceDb(input.workspaceId);
  const [ticket, assignee, by] = await Promise.all([
    db.supportTicket.findFirst({
      where: { id: input.ticketId, workspaceId: input.workspaceId },
      select: { number: true, subject: true, website: { select: { name: true } } },
    }),
    db.user.findUnique({ where: { id: input.assigneeId }, select: { email: true } }),
    db.user.findUnique({ where: { id: input.byUserId }, select: { name: true, email: true } }),
  ]);
  if (!ticket || !assignee) return;
  const topic = ticket.subject.replace(/\s+/g, " ").trim().slice(0, 120);
  const reference = formatReference(
    await websiteCode({ workspaceId: input.workspaceId, websiteId: input.websiteId }),
    ticket.number,
  );
  const subject = `Assigned to you: ${reference} ${topic}`;
  const mail = {
    to: assignee.email,
    subject,
    ...mailBody({
      title: subject,
      paragraphs: [`${by?.name || by?.email || "A colleague"} assigned you a support conversation in ${ticket.website.name}.`],
      action: { label: "Open the conversation", url: appAddress(`/support/inbox?ticket=${input.ticketId}`) },
      footer: `You get this because a conversation in ${ticket.website.name} was given to you.`,
    }),
  };
  await (deps.send ? deps.send(mail) : queueStaffMail("alert")(mail, input.workspaceId));
}

/** A person handed a conversation to a colleague: they get the notice in the app and an email. Routing uses the notice alone. */
export async function tellAssignee(input: Handover, deps: Deps = {}) {
  await notifyAssigned(input);
  if (!input.assigneeId || input.assigneeId === input.byUserId) return;
  // A mail failure never undoes the assignment.
  await emailAssignee({ ...input, assigneeId: input.assigneeId }, deps).catch((error) =>
    console.warn("[support] assignment email failed", error instanceof Error ? error.message : error),
  );
}
