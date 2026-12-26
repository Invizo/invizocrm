import { NextResponse } from "next/server";
import { z } from "zod";
import { MAX_PUBLIC_JSON_BYTES, readJson } from "@/lib/http/body";
import { readChatPost } from "@/lib/support/attachments";
import { ChatError } from "@/lib/support/chat";
import { CHAT_STATUS } from "@/lib/support/chat-auth";
import { flowPressSchema } from "@/lib/support-flows/press";
import { detailsSchema, saveVisitorDetails } from "@/lib/support/visitor-details";
import {
  authenticatePublic,
  openSession,
  PublicChatError,
  publicConversations,
  publicAbout,
  publicChoose,
  publicConfirm,
  publicHandoff,
  publicHeader,
  publicOpening,
  publicHistory,
  publicPoll,
  publicRate,
  publicRating,
  publicResolve,
  publicSearch,
  publicTyping,
  publicSend,
  publicStream,
  withCapacity,
} from "@/lib/support/public-chat";
import { RATING_VALUES } from "@/lib/support/ratings";
import { createLimiter } from "@/lib/support/rate-limit";
import { getWidgetByKey, loadPublicConfig, noteLoad, originAllowed } from "@/lib/support/widget";

type Ctx = { params: Promise<{ key: string; action: string }> };

function fail(error: unknown) {
  if (error instanceof PublicChatError)
    return NextResponse.json({ error: error.message, code: error.code }, { status: error.status });
  if (error instanceof ChatError) {
    const status = CHAT_STATUS[error.code];
    return NextResponse.json(
      { error: error.message, code: error.code },
      { status, headers: error.retryAfterSeconds ? { "Retry-After": String(error.retryAfterSeconds) } : undefined },
    );
  }
  throw error;
}

const bearer = (req: Request) => /^Bearer (.+)$/.exec(req.headers.get("authorization") ?? "")?.[1] ?? null;
const ids = z.object({ ticketId: z.string().max(60) });
const identitySchema = z.object({
  userId: z.union([z.string().trim().min(1).max(200), z.number().finite().transform(String)]),
  email: z.string().max(200).nullish(),
  name: z.string().max(200).nullish(),
  signature: z.string().max(200).nullish(),
  attributes: z.record(z.string().max(100), z.unknown()).nullish(),
});
const configLimiter = createLimiter({ limit: 600, windowMs: 60_000 });

/** Look and behaviour for the embed script. Cached for a minute; a host that is not allowed gets nothing. */
async function config(req: Request, key: string) {
  const widget = await getWidgetByKey(key);
  if (!widget) return NextResponse.json({ error: "Unknown widget", code: "not_found" }, { status: 404 });
  if (!configLimiter.take(widget.key))
    return NextResponse.json({ error: "Too many requests", code: "rate_limited" }, { status: 429 });
  const origin = req.headers.get("origin");
  const cross = origin && origin !== new URL(req.url).origin ? origin : null;
  const allowed = !cross || originAllowed(cross, widget.allowedDomains);
  if (cross && URL.canParse(cross) && cross.length <= 200) await noteLoad(widget, cross, allowed);
  if (!allowed)
    return NextResponse.json(
      { error: "This site is not allowed to use the chat", code: "forbidden_origin" },
      { status: 403, headers: { "Access-Control-Allow-Origin": cross as string, Vary: "Origin" } },
    );
  return NextResponse.json(await loadPublicConfig(widget), {
    headers: { "Cache-Control": "public, max-age=60", "Access-Control-Allow-Origin": cross ?? "*", Vary: "Origin" },
  });
}

export async function POST(req: Request, { params }: Ctx) {
  const { key, action } = await params;
  // The messages action may carry a file, so its body is read only after authentication.
  const body = action === "messages" ? null : await readJson(req, MAX_PUBLIC_JSON_BYTES).catch(() => null);
  try {
    if (action === "session") {
      const parsed = z
        .object({
          hostOrigin: z.string().max(200).nullish(),
          hostPath: z.string().max(2000).nullish(),
          prechat: z.record(z.string(), z.string().max(300)).nullish(),
          privacy: z.string().max(1000).nullish(),
          identity: identitySchema.nullish(),
          resume: z.string().max(1000).nullish(),
          continueToken: z.string().max(1000).nullish(),
        })
        .safeParse(body);
      if (!parsed.success) return NextResponse.json({ error: "Invalid request" }, { status: 400 });
      // The iframe cannot be trusted to name its host alone, so a cross-origin Origin header must agree with it.
      const header = req.headers.get("origin");
      const origin = header && header !== new URL(req.url).origin ? header : (parsed.data.hostOrigin ?? null);
      return NextResponse.json(
        await openSession(key, {
          origin,
          hostPath: parsed.data.hostPath,
          prechat: parsed.data.prechat,
          privacy: parsed.data.privacy,
          identity: parsed.data.identity,
          resume: parsed.data.resume,
          continueToken: parsed.data.continueToken,
        }),
      );
    }
    const ctx = await authenticatePublic(key, bearer(req));
    if (action === "messages") {
      const post = await readChatPost(req);
      if (!post)
        return NextResponse.json(
          { error: "Invalid message, or the image is over 4 MB", code: "invalid_message" },
          { status: 400 },
        );
      return NextResponse.json(await withCapacity(ctx, () => publicSend(ctx, post)), { status: 201 });
    }
    if (action === "opening") {
      const parsed = z.object({ path: z.string().max(500).nullish() }).safeParse(body);
      if (!parsed.success) return NextResponse.json({ error: "Invalid request" }, { status: 400 });
      return NextResponse.json(await publicOpening(ctx, parsed.data.path ?? null));
    }
    if (action === "about") {
      const parsed = z.object({ path: z.string().max(500).nullish(), ticketId: z.string().max(60).nullish() }).safeParse(body);
      if (!parsed.success) return NextResponse.json({ error: "Invalid request" }, { status: 400 });
      return NextResponse.json(await publicAbout(ctx, parsed.data));
    }
    if (action === "flow") {
      const parsed = flowPressSchema.safeParse(body);
      if (!parsed.success) return NextResponse.json({ error: "Invalid request" }, { status: 400 });
      return NextResponse.json(await withCapacity(ctx, () => publicChoose(ctx, parsed.data)));
    }
    if (action === "search") {
      const parsed = z.object({ query: z.string().trim().min(1).max(200) }).safeParse(body);
      if (!parsed.success) return NextResponse.json({ error: "Invalid request" }, { status: 400 });
      return NextResponse.json(await publicSearch(ctx, parsed.data.query));
    }
    if (action === "resolve") {
      const parsed = ids.safeParse(body);
      if (!parsed.success) return NextResponse.json({ error: "Invalid request" }, { status: 400 });
      await publicResolve(ctx, parsed.data.ticketId);
      return NextResponse.json({ ok: true });
    }
    if (action === "handoff") {
      const parsed = ids.extend({ email: z.string().max(200).nullish() }).safeParse(body);
      if (!parsed.success) return NextResponse.json({ error: "Invalid request" }, { status: 400 });
      return NextResponse.json(await publicHandoff(ctx, parsed.data.ticketId, parsed.data.email));
    }
    if (action === "confirm") {
      const parsed = ids.extend({ runId: z.string().max(60), yes: z.boolean() }).safeParse(body);
      if (!parsed.success) return NextResponse.json({ error: "Invalid request" }, { status: 400 });
      return NextResponse.json(await withCapacity(ctx, () => publicConfirm(ctx, parsed.data)));
    }
    if (action === "details") {
      const parsed = detailsSchema.safeParse(body);
      if (!parsed.success) return NextResponse.json({ error: "Invalid request" }, { status: 400 });
      return NextResponse.json(await saveVisitorDetails(ctx, parsed.data));
    }
    if (action === "feedback") {
      const parsed = ids.extend({ turnId: z.string().max(60), helpful: z.boolean() }).safeParse(body);
      if (!parsed.success) return NextResponse.json({ error: "Invalid request" }, { status: 400 });
      await publicRate(ctx, parsed.data.ticketId, parsed.data.turnId, parsed.data.helpful);
      return NextResponse.json({ ok: true });
    }
    if (action === "typing") {
      const parsed = z.object({ ticketId: z.string().max(60).nullish(), on: z.boolean().default(true) }).safeParse(body);
      if (!parsed.success) return NextResponse.json({ error: "Invalid request" }, { status: 400 });
      await publicTyping(ctx, parsed.data.ticketId ?? null, parsed.data.on);
      return NextResponse.json({ ok: true });
    }
    if (action === "rating") {
      const parsed = ids.extend({ value: z.enum(RATING_VALUES), comment: z.string().max(1000).nullish() }).safeParse(body);
      if (!parsed.success) return NextResponse.json({ error: "Invalid request" }, { status: 400 });
      await publicRating(ctx, parsed.data.ticketId, parsed.data.value, parsed.data.comment);
      return NextResponse.json({ ok: true });
    }
    return NextResponse.json({ error: "Not found" }, { status: 404 });
  } catch (error) {
    return fail(error);
  }
}

export async function GET(req: Request, { params }: Ctx) {
  const { key, action } = await params;
  if (action === "config") return config(req, key);
  if (action !== "messages" && action !== "history" && action !== "team" && action !== "conversations" && action !== "stream")
    return NextResponse.json({ error: "Not found" }, { status: 404 });
  try {
    const ctx = await authenticatePublic(key, bearer(req));
    if (action === "history") return NextResponse.json(await publicHistory(ctx));
    if (action === "team") return NextResponse.json(await publicHeader(ctx));
    if (action === "conversations") return NextResponse.json(await publicConversations(ctx));
    const url = new URL(req.url);
    const ticketId = url.searchParams.get("ticketId");
    if (action === "stream")
      return ticketId
        ? await publicStream(ctx, ticketId, req.signal)
        : NextResponse.json({ error: "ticketId is required" }, { status: 400 });
    const afterRaw = url.searchParams.get("after");
    if (!ticketId) return NextResponse.json({ error: "ticketId is required" }, { status: 400 });
    return NextResponse.json(
      await publicPoll(ctx, ticketId, afterRaw && !Number.isNaN(Date.parse(afterRaw)) ? new Date(afterRaw) : null),
    );
  } catch (error) {
    return fail(error);
  }
}
