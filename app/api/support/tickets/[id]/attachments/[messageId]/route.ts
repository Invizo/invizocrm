import { NextResponse, type NextRequest } from "next/server";
import { workspaceDb } from "@/lib/db";
import { requireSupportAccess } from "@/lib/support/access";
import { filesOf, chatStorage } from "@/lib/support/attachments";
import { canHandle } from "@/lib/support/permissions";
import { tenantWhere } from "@/lib/support/tenant";

const missing = () => NextResponse.json({ error: "Attachment not found" }, { status: 404 });

/** The bucket is private; images reach agents only through this signed-in, tenant-checked route. */
export async function GET(req: NextRequest, { params }: { params: Promise<{ id: string; messageId: string }> }) {
  const query = new URL(req.url).searchParams;
  const access = await requireSupportAccess(query.get("websiteId"));
  if (access.error) return access.error;
  const { id, messageId } = await params;
  const message = await workspaceDb(access.workspaceId).supportMessage.findFirst({
    where: { id: messageId, ticketId: id, ...tenantWhere(access.tenant) },
    select: { attachments: true, ticket: { select: { assigneeId: true, tags: true } } },
  });
  // A junior does not open a conversation of someone else, so not its files either.
  if (!message || !canHandle(access.permissions, access.userId, message.ticket)) return missing();
  const file = filesOf(message.attachments)[Number(query.get("file") ?? 0)];
  const bytes = file ? await chatStorage.get(file.key) : null;
  if (!file || !bytes) return missing();
  return new NextResponse(Buffer.from(bytes), {
    headers: {
      "Content-Type": file.type,
      "Content-Disposition": `inline; filename*=UTF-8''${encodeURIComponent(file.name)}`,
      "X-Content-Type-Options": "nosniff",
      "Cache-Control": "private, max-age=3600",
    },
  });
}
