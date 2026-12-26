import { NextResponse, type NextRequest } from "next/server";
import { z } from "zod";
import { readJson } from "@/lib/http/body";
import { forbidden, requireSupportAccess } from "@/lib/support/access";
import { workspaceDb } from "@/lib/db";
import { canHandle } from "@/lib/support/permissions";
import { tenantWhere } from "@/lib/support/tenant";
import { MAX_REQUESTED, previewReply, requestTranslations } from "@/lib/support/ticket-translation";
import { TicketNotFoundError } from "@/lib/support/tickets";
import { TranslateError } from "@/lib/support/translate";
import { translateStatus } from "@/lib/support/translate-status";

const Body = z.union([
  z.object({
    websiteId: z.number().int().positive(),
    text: z.string().trim().min(1).max(20_000),
    backCheck: z.boolean().optional(),
  }),
  z.object({ websiteId: z.number().int().positive(), messageIds: z.array(z.string().min(1).max(60)).min(1).max(MAX_REQUESTED) }),
]);

/** Previews a reply in the visitor's language, or translates messages a teammate asked for. */
export async function POST(req: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const parsed = Body.safeParse(await readJson(req).catch(() => null));
  if (!parsed.success) return NextResponse.json({ error: "Invalid body" }, { status: 400 });
  const access = await requireSupportAccess(parsed.data.websiteId);
  if (access.error) return access.error;
  const { id } = await params;
  const ticket = await workspaceDb(access.tenant.workspaceId).supportTicket.findFirst({
    where: { id, ...tenantWhere(access.tenant) },
    select: { assigneeId: true, tags: true },
  });
  if (!ticket) return NextResponse.json({ error: "This conversation was not found." }, { status: 404 });
  if (!canHandle(access.permissions, access.userId, ticket)) return forbidden("This conversation belongs to another agent");
  try {
    if ("text" in parsed.data) return NextResponse.json(await previewReply(access.tenant, id, parsed.data));
    await requestTranslations(access.tenant, id, parsed.data.messageIds);
    return NextResponse.json({ ok: true });
  } catch (error) {
    if (error instanceof TicketNotFoundError)
      return NextResponse.json({ error: "This conversation was not found." }, { status: 404 });
    if (error instanceof TranslateError)
      return NextResponse.json({ error: error.message, code: error.code }, { status: translateStatus(error.code) });
    throw error;
  }
}
