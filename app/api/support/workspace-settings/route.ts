import { NextResponse, type NextRequest } from "next/server";
import { readJson } from "@/lib/http/body";
import { requireSupportMember } from "@/lib/support/access";
import { saveWorkspaceSettings, TranslationBlockedError } from "@/lib/support/settings";
import { workspaceSettingsSchema } from "@/lib/support/settings-schema";

/** Support › Settings: hours, reply targets, translation, topics and routing for every website of the workspace. */
export async function PUT(req: NextRequest) {
  const parsed = workspaceSettingsSchema.safeParse(await readJson(req).catch(() => null));
  if (!parsed.success)
    return NextResponse.json({ error: parsed.error.issues[0]?.message ?? "Invalid settings" }, { status: 400 });
  const access = await requireSupportMember("editSettings");
  if (access.error) return access.error;
  try {
    await saveWorkspaceSettings(access.workspaceId, parsed.data);
  } catch (error) {
    if (!(error instanceof TranslationBlockedError)) throw error;
    return NextResponse.json({ error: error.message }, { status: 409 });
  }
  return NextResponse.json({ ok: true });
}
