import { NextResponse, type NextRequest } from "next/server";
import { z } from "zod";
import { readJson } from "@/lib/http/body";
import { requireSupportAccess } from "@/lib/support/access";
import { BotSetupError, profileSchema, saveProfile } from "@/lib/support-bot/profile";
import { getT } from "@/lib/i18n/server";

export async function PUT(req: NextRequest) {
  const raw = await readJson(req).catch(() => null);
  const body = z.object({ websiteId: z.number().int().positive() }).extend(profileSchema.shape).safeParse(raw);
  if (!body.success)
    return NextResponse.json(
      { error: body.error.issues[0]?.message ?? (await getT("supportAdmin"))("botApiCheckSettings") },
      { status: 400 },
    );
  const access = await requireSupportAccess(body.data.websiteId, "editBot");
  if (access.error) return access.error;
  const { name, greeting, tone, topics, sensitiveTopics, minConfidence, accentColor, answerMode } = body.data;
  try {
    await saveProfile(access.tenant, { name, greeting, tone, topics, sensitiveTopics, minConfidence, accentColor, answerMode });
  } catch (error) {
    if (error instanceof BotSetupError) return NextResponse.json({ error: error.message }, { status: 400 });
    throw error;
  }
  return NextResponse.json({ ok: true });
}
