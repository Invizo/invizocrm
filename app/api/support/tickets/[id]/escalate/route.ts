import { NextResponse, type NextRequest } from "next/server";
import { z } from "zod";
import { readJson } from "@/lib/http/body";
import { forbidden, requireSupportAccess } from "@/lib/support/access";
import { autoAssign } from "@/lib/support/assignment";
import { workspaceDb } from "@/lib/db";
import { notifyEscalated } from "@/lib/support/notifications";
import { tellAssignee } from "@/lib/support/assignment-email";
import { ESCALATED_TAG, canHandle, passedOnText } from "@/lib/support/permissions";
import { tenantWhere } from "@/lib/support/tenant";
import { TicketNotFoundError, appendMessage, setTags } from "@/lib/support/tickets";

const Body = z.object({
  websiteId: z.number().int().positive(),
  level: z.enum(["agent", "manager"]),
  note: z.string().trim().min(1, "Add a note so the next person knows why").max(2000),
});

/** A junior agent passes a conversation up: tagged, noted, and routed to an online agent of the chosen level or the shared queue. */
export async function POST(req: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const parsed = Body.safeParse(await readJson(req).catch(() => null));
  if (!parsed.success) return NextResponse.json({ error: parsed.error.issues[0]?.message ?? "Invalid body" }, { status: 400 });
  const access = await requireSupportAccess(parsed.data.websiteId, "escalate");
  if (access.error) return access.error;
  const { id } = await params;
  const { tenant, userId } = access;
  const ticket = await workspaceDb(tenant.workspaceId).supportTicket.findFirst({
    where: { id, ...tenantWhere(tenant) },
    select: { assigneeId: true, tags: true },
  });
  if (!ticket) return NextResponse.json({ error: "This conversation was not found." }, { status: 404 });
  if (!canHandle(access.permissions, userId, ticket)) return forbidden("This conversation belongs to another agent");
  try {
    await setTags(tenant, id, [...new Set([...ticket.tags, ESCALATED_TAG])]);
    await appendMessage(tenant, id, {
      authorType: "NOTE",
      authorUserId: userId,
      body: passedOnText(access.displayName, parsed.data.level, parsed.data.note),
    });
    const assigneeId = await autoAssign(tenant, id, { levels: [parsed.data.level], exclude: userId });
    await tellAssignee({ ...tenant, ticketId: id, assigneeId, byUserId: userId });
    if (!assigneeId) await notifyEscalated({ ...tenant, ticketId: id, level: parsed.data.level, byUserId: userId });
    return NextResponse.json({ ok: true, assigned: Boolean(assigneeId) });
  } catch (error) {
    if (error instanceof TicketNotFoundError)
      return NextResponse.json({ error: "This conversation was not found." }, { status: 404 });
    throw error;
  }
}
