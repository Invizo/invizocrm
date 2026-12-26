import { NextResponse, type NextRequest } from "next/server";
import { z } from "zod";
import { readJson } from "@/lib/http/body";
import { getT } from "@/lib/i18n/server";
import { forbidden, requireSupportAccess } from "@/lib/support/access";
import { agentLoad, offerNext } from "@/lib/support/assignment";
import { workspaceDb } from "@/lib/db";
import { tellAssignee } from "@/lib/support/assignment-email";
import { notifyAssigned } from "@/lib/support/notifications";
import { isLanguageCode } from "@/lib/support/languages";
import { ESCALATED_TAG, canHandle } from "@/lib/support/permissions";
import { tenantWhere } from "@/lib/support/tenant";
import {
  SnoozeError,
  TicketNotFoundError,
  appendMessage,
  assignTicket,
  changeStatus,
  setPriority,
  setStarred,
  setTags,
  snoozeTicket,
} from "@/lib/support/tickets";

const Body = z.object({
  websiteId: z.number().int().positive(),
  status: z.enum(["OPEN", "PENDING", "SOLVED"]).optional(),
  priority: z.enum(["LOW", "NORMAL", "HIGH", "URGENT"]).optional(),
  assigneeId: z.union([z.literal("me"), z.string().min(1).max(60), z.null()]).optional(),
  /** Sent after the assigner saw the over-capacity warning and went ahead. */
  confirmOverCapacity: z.boolean().optional(),
  starred: z.boolean().optional(),
  tags: z.array(z.string().max(32)).max(20).optional(),
  visitorLanguage: z.string().refine(isLanguageCode, "Unknown language").optional(),
  translateOff: z.boolean().optional(),
  /** An ISO time to snooze until; null brings the conversation back now. */
  snoozedUntil: z.union([z.string().datetime({ offset: true }), z.null()]).optional(),
});

export async function PATCH(req: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const parsed = Body.safeParse(await readJson(req).catch(() => null));
  if (!parsed.success) return NextResponse.json({ error: "Invalid body", issues: parsed.error.issues }, { status: 400 });
  const access = await requireSupportAccess(parsed.data.websiteId);
  if (access.error) return access.error;
  const { id } = await params;
  const { status, priority, assigneeId, tags, starred, confirmOverCapacity, visitorLanguage, translateOff, snoozedUntil } =
    parsed.data;
  const { permissions, userId, tenant } = access;
  const db = workspaceDb(tenant.workspaceId);
  const ticket = await db.supportTicket.findFirst({
    where: { id, ...tenantWhere(tenant) },
    select: { assigneeId: true, tags: true },
  });
  if (!ticket) return NextResponse.json({ error: "This conversation was not found." }, { status: 404 });

  const language = visitorLanguage !== undefined || translateOff !== undefined;
  const changes =
    status !== undefined ||
    priority !== undefined ||
    assigneeId !== undefined ||
    tags !== undefined ||
    language ||
    snoozedUntil !== undefined;
  if (changes && !canHandle(permissions, userId, ticket)) {
    return forbidden(
      ticket.tags.includes(ESCALATED_TAG) && ticket.assigneeId === null
        ? "This conversation was passed upward; someone who takes those picks it up"
        : "This conversation belongs to another agent",
    );
  }
  const toOther = typeof assigneeId === "string" && assigneeId !== "me" && assigneeId !== userId;
  if (toOther && !permissions.assignOthers) return forbidden("Your level cannot assign conversations to other people");
  // A junior may drop tags they added, but not the ones that keep a conversation out of their hands.
  const nextTags =
    tags && !permissions.handleAny ? [...new Set([...tags, ...ticket.tags.filter((tag) => tag === ESCALATED_TAG)])] : tags;
  if (
    tags &&
    permissions.escalate &&
    !ticket.tags.includes(ESCALATED_TAG) &&
    tags.some((tag) => tag.toLowerCase() === ESCALATED_TAG)
  ) {
    return forbidden('Use "Pass upward" so the conversation reaches the right person');
  }

  try {
    if (toOther) {
      // Forwarding: only to an active member of this workspace who has a support level.
      const member = await db.membership.findFirst({
        where: {
          workspaceId: tenant.workspaceId,
          userId: assigneeId,
          deactivatedAt: null,
          OR: [{ supportLevel: { not: null } }, { kind: "ADMIN" }],
        },
        select: { user: { select: { name: true } } },
      });
      if (!member) return NextResponse.json({ error: (await getT("support"))("apiNotOnTeam") }, { status: 400 });
      const name = member.user.name;
      // Capacity never blocks a manual assignment; the assigner confirms when the agent is already full.
      if (ticket.assigneeId !== assigneeId && !confirmOverCapacity) {
        const load = await agentLoad(tenant.workspaceId, assigneeId);
        if (load && load.open >= load.capacity) {
          return NextResponse.json(
            {
              error: (await getT("support"))("apiOverCapacity", { name, open: load.open, capacity: load.capacity }),
              code: "over_capacity",
              open: load.open,
              capacity: load.capacity,
              name,
            },
            { status: 409 },
          );
        }
      }
      if (status) await changeStatus(tenant, id, status);
      if (priority) await setPriority(tenant, id, priority);
      await assignTicket(tenant, id, assigneeId);
      await tellAssignee({ ...tenant, ticketId: id, assigneeId, byUserId: userId });
      await appendMessage(tenant, id, {
        authorType: "NOTE",
        authorUserId: userId,
        body: `${access.displayName} forwarded this to ${name}.`,
      });
    } else {
      if (status) await changeStatus(tenant, id, status);
      if (priority) await setPriority(tenant, id, priority);
      if (assigneeId !== undefined) await assignTicket(tenant, id, assigneeId === null ? null : userId);
    }
    if (language)
      await db.supportTicket.updateMany({ where: { id, ...tenantWhere(tenant) }, data: { visitorLanguage, translateOff } });
    if (snoozedUntil !== undefined) await snoozeTicket(tenant, id, snoozedUntil === null ? null : new Date(snoozedUntil), userId);
    if (starred !== undefined) await setStarred(tenant, userId, id, starred);
    if (nextTags) await setTags(tenant, id, nextTags);
    if (status === "SOLVED") {
      // Finishing a chat frees a slot: the oldest waiting hand-off this agent may take is theirs first.
      const offered = await offerNext(tenant.workspaceId, userId).catch(() => null);
      if (offered)
        await notifyAssigned({
          workspaceId: tenant.workspaceId,
          websiteId: offered.websiteId,
          ticketId: offered.id,
          assigneeId: userId,
          byUserId: null,
        });
    }
    return NextResponse.json({ ok: true });
  } catch (error) {
    if (error instanceof TicketNotFoundError)
      return NextResponse.json({ error: "This conversation was not found." }, { status: 404 });
    if (error instanceof SnoozeError) return NextResponse.json({ error: error.message }, { status: 400 });
    throw error;
  }
}
