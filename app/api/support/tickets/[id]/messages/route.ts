import { keepImage, readReplyPost } from "@/lib/support/attachments";
import { recordMentions } from "@/lib/support/mentions";
import { workspaceDb } from "@/lib/db";
import { tenantWhere } from "@/lib/support/tenant";
import { NextResponse, type NextRequest } from "next/server";
import { z } from "zod";
import { getT } from "@/lib/i18n/server";
import { ApiError } from "@/lib/http/errors";
import { checkCards } from "@/lib/properties/cards";
import { forbidden, requireSupportAccess } from "@/lib/support/access";
import { canHandle } from "@/lib/support/permissions";
import { findUnfilled } from "@/lib/support/macros";
import { findPlaceholder } from "@/lib/support/placeholders";
import { outgoingReply, PreviewRequiredError } from "@/lib/support/ticket-translation";
import { TranslateError } from "@/lib/support/translate";
import { translateStatus } from "@/lib/support/translate-status";
import { TicketNotFoundError, appendMessage } from "@/lib/support/tickets";
import { assertCanReply, sendReply } from "@/lib/channels/reply";
import { emailWhenAway } from "@/lib/support/away-email";
import { SENT_PROPERTIES, SENT_PROPERTY } from "@/lib/support/widget-strings";

const Body = z.object({
  websiteId: z.number().int().positive(),
  kind: z.enum(["reply", "note"]),
  threadId: z.string().min(1).max(60).optional(),
  body: z.string().trim().max(20_000),
  setPending: z.boolean().optional(),
  /** The previewed translation of `body`, in the visitor's language. */
  translated: z.string().trim().min(1).max(20_000).optional(),
  asWritten: z.boolean().optional(),
  /** Homes to send as cards. */
  propertyIds: z.array(z.string().min(1).max(60)).max(20).optional(),
});

export async function POST(req: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const post = await readReplyPost(req);
  if (!post) return NextResponse.json({ error: (await getT("support"))("apiImageTooLarge") }, { status: 413 });
  const parsed = Body.refine(
    (reply) => reply.body !== "" || post.file || (reply.kind === "reply" && reply.propertyIds?.length),
    "Write a message first",
  ).safeParse(post.reply);
  if (!parsed.success) return NextResponse.json({ error: "Invalid body", issues: parsed.error.issues }, { status: 400 });
  const access = await requireSupportAccess(parsed.data.websiteId);
  if (access.error) return access.error;
  const { id } = await params;
  try {
    const ticket = await workspaceDb(access.tenant.workspaceId).supportTicket.findFirst({
      where: { id, ...tenantWhere(access.tenant) },
      select: {
        ...{ id: true, assigneeId: true, tags: true },
        ...{ channel: true, channelNumberId: true, requesterPhone: true, visitorKey: true },
      },
    });
    if (!ticket) throw new TicketNotFoundError();
    // Junior agents write only in their own and unassigned conversations; the rest open read-only.
    if (!canHandle(access.permissions, access.userId, ticket)) return forbidden("This conversation belongs to another agent");
    if (parsed.data.kind === "reply") {
      for (const text of [parsed.data.body, parsed.data.translated ?? ""]) {
        const gap = findUnfilled(text) ?? findPlaceholder(text);
        if (gap)
          return NextResponse.json(
            { error: (await getT("support"))("apiReplaceGap", { gap }), code: "unfinished_text" },
            { status: 400 },
          );
      }
      await assertCanReply(workspaceDb(access.tenant.workspaceId), ticket);
      if (post.file && ticket.channel !== "CHAT")
        return NextResponse.json({ error: (await getT("support"))("apiNoPictures"), code: "image" }, { status: 400 });
    }
    const homes =
      parsed.data.kind === "reply"
        ? await checkCards(access.context.db, access.context.access, parsed.data.propertyIds ?? [])
        : [];
    // Decided before anything is stored, so a translation that fails sends nothing. A note is never translated.
    const out = parsed.data.kind === "reply" && parsed.data.body ? await outgoingReply(access.tenant, id, parsed.data) : null;
    const image = post.file ? await keepImage(access.tenant, post.file) : null;
    if (image && "reason" in image) return NextResponse.json({ error: image.reason, code: "image" }, { status: 400 });
    const message = await appendMessage(access.tenant, id, {
      authorType: parsed.data.kind === "note" ? "NOTE" : "AGENT",
      authorUserId: access.userId,
      body:
        out?.body ??
        (parsed.data.body || (image ? (await getT("support"))("imageOnly") : homes.length > 1 ? SENT_PROPERTIES : SENT_PROPERTY)),
      attachments: image ? { files: [image.kept] } : undefined,
      translation: out?.translation ?? undefined,
      propertyIds: homes,
      setPending: parsed.data.setPending,
      threadId: parsed.data.kind === "note" ? parsed.data.threadId : undefined,
    });
    if (parsed.data.kind === "note")
      await recordMentions(access.tenant, { ticketId: id, body: parsed.data.body, authorId: access.userId });
    // The reply is saved. A queue that is down must not make the teammate send it a second time.
    if (parsed.data.kind === "reply" && ticket.channel !== "CHAT")
      await sendReply(access.tenant, ticket, message, { id: access.userId, name: access.displayName });
    else if (parsed.data.kind === "reply")
      await emailWhenAway(access.tenant, id, message.createdAt).catch((error: Error) =>
        console.error("[support] email for an absent visitor was not queued", error.message),
      );
    return NextResponse.json({ ok: true }, { status: 201 });
  } catch (error) {
    if (error instanceof ApiError) return NextResponse.json({ error: error.message, code: error.code }, { status: error.status });
    if (error instanceof TicketNotFoundError)
      return NextResponse.json({ error: (await getT("support"))("apiTicketNotFound") }, { status: 404 });
    if (error instanceof PreviewRequiredError)
      return NextResponse.json({ error: error.message, code: "preview_required" }, { status: 409 });
    if (error instanceof TranslateError)
      return NextResponse.json(
        { error: `${error.message} Nothing was sent.`, code: error.code },
        { status: translateStatus(error.code) },
      );
    throw error;
  }
}
