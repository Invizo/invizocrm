import { NextResponse, type NextRequest } from "next/server";
import { z } from "zod";
import { replyTemplates, sendTemplateReply } from "@/lib/channels/reply";
import { workspaceDb } from "@/lib/db";
import { readJson } from "@/lib/http/body";
import { ApiError } from "@/lib/http/errors";
import { forbidden, requireSupportAccess } from "@/lib/support/access";
import { canHandle } from "@/lib/support/permissions";
import { tenantWhere } from "@/lib/support/tenant";

type Params = { params: Promise<{ id: string }> };
const Body = z.object({
  websiteId: z.number().int().positive(),
  templateId: z.string().min(1).max(60),
  values: z.array(z.string().max(500)).max(20),
});

async function open(websiteId: number, id: string) {
  const access = await requireSupportAccess(websiteId);
  if (access.error) return { error: access.error };
  const ticket = await workspaceDb(access.tenant.workspaceId).supportTicket.findFirst({
    where: { id, ...tenantWhere(access.tenant) },
    select: {
      ...{ id: true, assigneeId: true, tags: true },
      ...{ channel: true, channelNumberId: true, requesterPhone: true, visitorKey: true },
    },
  });
  if (!ticket) return { error: NextResponse.json({ error: "This conversation was not found." }, { status: 404 }) };
  if (!canHandle(access.permissions, access.userId, ticket))
    return { error: forbidden("This conversation belongs to another agent") };
  return { access, ticket };
}

/** The approved WhatsApp templates, filled as far as the CRM knows the values. */
export async function GET(req: NextRequest, { params }: Params) {
  const found = await open(Number(req.nextUrl.searchParams.get("websiteId")) || 0, (await params).id);
  if ("error" in found) return found.error;
  const { access, ticket } = found;
  return NextResponse.json(await replyTemplates(workspaceDb(access.tenant.workspaceId), ticket.id, access.userId));
}

export async function POST(req: NextRequest, { params }: Params) {
  const parsed = Body.safeParse(await readJson(req).catch(() => null));
  if (!parsed.success) return NextResponse.json({ error: "Invalid body" }, { status: 400 });
  const found = await open(parsed.data.websiteId, (await params).id);
  if ("error" in found) return found.error;
  const { access, ticket } = found;
  try {
    await sendTemplateReply(access.tenant, ticket, parsed.data, { id: access.userId, name: access.displayName });
    return NextResponse.json({ ok: true }, { status: 201 });
  } catch (error) {
    if (error instanceof ApiError) return NextResponse.json({ error: error.message, code: error.code }, { status: error.status });
    throw error;
  }
}
