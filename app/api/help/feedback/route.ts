import { NextResponse } from "next/server";
import { z } from "zod";
import { MAX_PUBLIC_JSON_BYTES, readJson } from "@/lib/http/body";
import { HelpNotFoundError, recordFeedback } from "@/lib/support/help";
import { loadHelpSiteByAnySlug } from "@/lib/support/help-site";
import { callerAddress } from "@/lib/security/rate-limit";
import { createLimiter } from "@/lib/support/rate-limit";

const limiter = createLimiter({ limit: 20, windowMs: 60_000 });

const bodySchema = z.object({
  workspaceSlug: z.string().min(1).max(120),
  websiteSlug: z.string().min(1).max(120),
  articleId: z.string().min(1).max(60),
  helpful: z.boolean(),
});

export async function POST(request: Request) {
  if (!limiter.take(callerAddress(request))) return NextResponse.json({ error: "Too many requests" }, { status: 429 });
  const parsed = bodySchema.safeParse(await readJson(request, MAX_PUBLIC_JSON_BYTES).catch(() => null));
  if (!parsed.success) return NextResponse.json({ error: "Invalid request" }, { status: 400 });
  const site = await loadHelpSiteByAnySlug(parsed.data.workspaceSlug, parsed.data.websiteSlug);
  if (!site) return NextResponse.json({ error: "Not found" }, { status: 404 });
  try {
    await recordFeedback(site.tenant, parsed.data.articleId, parsed.data.helpful);
  } catch (error) {
    if (error instanceof HelpNotFoundError) return NextResponse.json({ error: "Not found" }, { status: 404 });
    throw error;
  }
  return NextResponse.json({ ok: true }, { status: 201 });
}
