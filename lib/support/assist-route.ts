import { NextResponse, type NextRequest } from "next/server";
import { z } from "zod";
import type { ModelCall } from "@/lib/ai/model";
import { aiConsent } from "@/lib/ai/providers";
import { workspaceDb } from "@/lib/db";
import { readJson } from "@/lib/http/body";
import { forbidden, requireSupportAccess } from "@/lib/support/access";
import { canHandle } from "@/lib/support/permissions";
import { createLimiter } from "@/lib/support/rate-limit";
import { tenantWhere, type Tenant } from "@/lib/support/tenant";
import { AssistError } from "@/lib/support-bot/assist";
import { supportBotModelCall } from "@/lib/support-bot/model-chain";

const Body = z.object({ websiteId: z.number().int().positive() });
const limiter = createLimiter({ limit: 30, windowMs: 10 * 60_000 });

type Use = "summary" | "reply";
type Context = { tenant: Tenant; ticketId: string; userId: string; displayName: string; call: ModelCall };

/**
 * The shared front door of the two conversation AI routes. In order: the member can see the conversation, the
 * workspace allowed AI providers, one is set up, and the member is within the limit. Only then is anything sent to a model.
 */
export async function runConversationAssist<T>(
  req: NextRequest,
  params: Promise<{ id: string }>,
  use: Use,
  work: (context: Context) => Promise<T>,
) {
  const parsed = Body.safeParse(await readJson(req).catch(() => null));
  if (!parsed.success) return NextResponse.json({ error: "Invalid body" }, { status: 400 });
  const access = await requireSupportAccess(parsed.data.websiteId);
  if (access.error) return access.error;
  const { tenant, permissions, userId } = access;
  const ticketId = (await params).id;
  const ticket = await workspaceDb(tenant.workspaceId).supportTicket.findFirst({
    where: { id: ticketId, ...tenantWhere(tenant) },
    select: { assigneeId: true, tags: true, channel: true },
  });
  if (!ticket) return NextResponse.json({ error: "This conversation was not found." }, { status: 404 });
  // A junior agent does not open a conversation that belongs to someone else, so cannot have it summarized either.
  if (!canHandle(permissions, userId, ticket)) return forbidden("This conversation belongs to another agent.");

  if (!(await aiConsent(tenant.workspaceId)))
    return NextResponse.json(
      { error: "Your workspace has not allowed AI providers yet. An admin can do that in the settings.", code: "consent" },
      { status: 409 },
    );
  const call = await supportBotModelCall(tenant.workspaceId, { eachMs: 30_000, totalMs: 60_000 });
  if (!call)
    return NextResponse.json({ error: "No AI provider is set up. An admin can add one in the settings." }, { status: 503 });
  if (!limiter.take(`${tenant.workspaceId}:${userId}`))
    return NextResponse.json({ error: "Too many requests. Wait a few minutes and try again." }, { status: 429 });
  try {
    return NextResponse.json(await work({ tenant, ticketId, userId, displayName: access.displayName, call }), {
      headers: { "Cache-Control": "no-store" },
    });
  } catch (error) {
    if (error instanceof AssistError)
      return NextResponse.json(
        { error: error.message, code: error.code },
        { status: error.code === "not_found" ? 404 : error.code === "too_short" ? 422 : 502 },
      );
    // The message can carry a provider's words; the conversation's text never reaches the log.
    console.error(`[support-assist] ${use} failed`, (error as Error).message.slice(0, 200));
    return NextResponse.json(
      {
        error: use === "summary" ? "The AI could not write a summary. Try again." : "The AI could not write a draft. Try again.",
      },
      { status: 502 },
    );
  }
}
