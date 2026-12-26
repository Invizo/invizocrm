import { NextResponse, type NextRequest } from "next/server";
import { z } from "zod";
import { readJson } from "@/lib/http/body";
import { requireSupportAccess } from "@/lib/support/access";
import { composeArticle, composeInput } from "@/lib/support/help-compose";
import { createLimiter } from "@/lib/support/rate-limit";
import { supportBotModelCall } from "@/lib/support-bot/model-chain";
import { aiConsent } from "@/lib/ai/providers";
import { getT } from "@/lib/i18n/server";

const Body = composeInput.extend({ websiteId: z.number().int().positive() });
const limiter = createLimiter({ limit: 20, windowMs: 10 * 60_000 });

export async function POST(req: NextRequest) {
  const parsed = Body.safeParse(await readJson(req).catch(() => null));
  if (!parsed.success) return NextResponse.json({ error: parsed.error.issues[0]?.message ?? "Invalid body" }, { status: 400 });
  const access = await requireSupportAccess(parsed.data.websiteId, "editHelp");
  if (access.error) return access.error;
  const t = await getT("supportAdmin");
  if (!(await aiConsent(access.tenant.workspaceId))) return NextResponse.json({ error: t("helpApiConsent") }, { status: 409 });
  // A whole article takes longer to write than a chat answer.
  const call = await supportBotModelCall(access.tenant.workspaceId, { eachMs: 45_000, totalMs: 90_000 });
  if (!call) return NextResponse.json({ error: t("helpApiNoProvider") }, { status: 503 });
  if (!limiter.take(access.tenant.workspaceId)) return NextResponse.json({ error: t("helpApiTooMany") }, { status: 429 });
  try {
    return NextResponse.json(await composeArticle(parsed.data, call));
  } catch (error) {
    console.error("[help-compose] failed", (error as Error).message.slice(0, 200));
    return NextResponse.json({ error: t("helpApiComposeFailed") }, { status: 502 });
  }
}
