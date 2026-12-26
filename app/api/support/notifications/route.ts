import { NextResponse } from "next/server";
import { z } from "zod";
import { readJson } from "@/lib/http/body";
import { requireSupportMember } from "@/lib/support/access";
import { workspaceDb } from "@/lib/db";
import { loadNotificationFeed, markTicketNotificationsRead } from "@/lib/support/notifications";

export async function GET() {
  const access = await requireSupportMember();
  if (access.error) return access.error;
  const feed = await loadNotificationFeed(access.userId, access.workspaceId);
  return NextResponse.json(feed, { headers: { "Cache-Control": "no-store" } });
}

/** Marks one ticket's notices read for this member; the visitor-reply notice clears through the read state. */
export async function POST(req: Request) {
  const access = await requireSupportMember();
  if (access.error) return access.error;
  const body = z.object({ ticketId: z.string().min(1).max(60) }).safeParse(await readJson(req).catch(() => null));
  if (!body.success) return NextResponse.json({ error: "Invalid body" }, { status: 400 });
  const db = workspaceDb(access.workspaceId);
  const ticket = await db.supportTicket.findFirst({
    where: { id: body.data.ticketId, workspaceId: access.workspaceId },
    select: { id: true, websiteId: true },
  });
  if (!ticket) return NextResponse.json({ error: "This conversation was not found." }, { status: 404 });
  await Promise.all([
    markTicketNotificationsRead(access.workspaceId, access.userId, ticket.id),
    db.supportReadState.upsert({
      where: { userId_ticketId: { userId: access.userId, ticketId: ticket.id } },
      create: { workspaceId: access.workspaceId, websiteId: ticket.websiteId, userId: access.userId, ticketId: ticket.id },
      update: { readAt: new Date() },
    }),
  ]);
  return NextResponse.json({ ok: true });
}
