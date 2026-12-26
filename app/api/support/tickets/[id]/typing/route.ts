import { NextResponse, type NextRequest } from "next/server";
import { z } from "zod";
import { readJson } from "@/lib/http/body";
import { forbidden, requireSupportAccess } from "@/lib/support/access";
import { workspaceDb } from "@/lib/db";
import { canHandle } from "@/lib/support/permissions";
import { tenantWhere } from "@/lib/support/tenant";
import { markColleagueTyping, setTyping } from "@/lib/support/typing";

/** An agent is writing a reply; the visitor's chat shows the dots and colleagues see who it is. Notes never send this. */
export async function POST(req: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const parsed = z
    .object({ websiteId: z.number().int().positive(), on: z.boolean().default(true) })
    .safeParse(await readJson(req).catch(() => null));
  if (!parsed.success) return NextResponse.json({ error: "Invalid body" }, { status: 400 });
  const access = await requireSupportAccess(parsed.data.websiteId);
  if (access.error) return access.error;
  const { id } = await params;
  const ticket = await workspaceDb(access.workspaceId).supportTicket.findFirst({
    where: { id, ...tenantWhere(access.tenant) },
    select: { id: true, assigneeId: true, tags: true },
  });
  if (!ticket) return NextResponse.json({ error: "This conversation was not found." }, { status: 404 });
  if (!canHandle(access.permissions, access.userId, ticket)) return forbidden("This conversation belongs to another agent");
  if (parsed.data.on) await markColleagueTyping(access.workspaceId, ticket.id, access.userId);
  await setTyping(access.workspaceId, ticket.id, "agent", parsed.data.on);
  return NextResponse.json({ ok: true });
}
