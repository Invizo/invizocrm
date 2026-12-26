import { NextResponse, type NextRequest } from "next/server";
import { readJson } from "@/lib/http/body";
import { requireSupportMember } from "@/lib/support/access";
import { MacroConflictError, MacroWebsiteError, createMacro } from "@/lib/support/settings";
import { macroSchema } from "@/lib/support/settings-schema";

/** A saved reply for every website (websiteId null) or for one website of the workspace. */
export async function POST(req: NextRequest) {
  const parsed = macroSchema.safeParse(await readJson(req).catch(() => null));
  if (!parsed.success) return NextResponse.json({ error: "A saved reply needs a name and text" }, { status: 400 });
  const access = await requireSupportMember("editMacros");
  if (access.error) return access.error;
  try {
    return NextResponse.json(await createMacro(access.workspaceId, parsed.data), { status: 201 });
  } catch (error) {
    if (error instanceof MacroConflictError) return NextResponse.json({ error: error.message }, { status: 409 });
    if (error instanceof MacroWebsiteError) return NextResponse.json({ error: error.message }, { status: 404 });
    throw error;
  }
}
