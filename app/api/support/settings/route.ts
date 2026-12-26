import { NextResponse, type NextRequest } from "next/server";
import { z } from "zod";
import { readJson } from "@/lib/http/body";
import { requireSupportAccess } from "@/lib/support/access";
import { WebsiteCodeError, setWebsiteCode } from "@/lib/support/website-codes";
import { checkTranslationSwitch, saveSettings, TranslationBlockedError } from "@/lib/support/settings";
import { settingsSchema } from "@/lib/support/settings-schema";

/** One website's own settings. Hours, targets and translation sent as null go back to the workspace default. */
export async function PUT(req: NextRequest) {
  const raw = await readJson(req).catch(() => null);
  const websiteId = z.object({ websiteId: z.number().int().positive() }).safeParse(raw);
  if (!websiteId.success) return NextResponse.json({ error: "Invalid body" }, { status: 400 });
  const parsed = settingsSchema.safeParse(raw);
  if (!parsed.success)
    return NextResponse.json({ error: parsed.error.issues[0]?.message ?? "Invalid settings" }, { status: 400 });
  const access = await requireSupportAccess(websiteId.data.websiteId, "editSettings");
  if (access.error) return access.error;
  // Refusals come first, so one leaves nothing half saved.
  try {
    await checkTranslationSwitch(access.tenant, parsed.data);
  } catch (error) {
    if (!(error instanceof TranslationBlockedError)) throw error;
    return NextResponse.json({ error: error.message }, { status: 409 });
  }
  if (parsed.data.referenceCode) {
    try {
      await setWebsiteCode(access.tenant, parsed.data.referenceCode);
    } catch (error) {
      if (!(error instanceof WebsiteCodeError)) throw error;
      return NextResponse.json({ error: error.message }, { status: error.code === "invalid" ? 400 : 409 });
    }
  }
  await saveSettings(access.tenant, parsed.data);
  return NextResponse.json({ ok: true });
}
