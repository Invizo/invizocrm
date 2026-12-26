import { NextResponse, type NextRequest } from "next/server";
import { readJson } from "@/lib/http/body";
import { requireSupportMember } from "@/lib/support/access";
import { MacroConflictError, MacroWebsiteError, deleteMacro, updateMacro } from "@/lib/support/settings";
import { macroSchema } from "@/lib/support/settings-schema";

export async function PATCH(req: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const parsed = macroSchema.safeParse(await readJson(req).catch(() => null));
  if (!parsed.success) return NextResponse.json({ error: "A saved reply needs a name and text" }, { status: 400 });
  const access = await requireSupportMember("editMacros");
  if (access.error) return access.error;
  try {
    return (await updateMacro(access.workspaceId, (await params).id, parsed.data))
      ? NextResponse.json({ ok: true })
      : NextResponse.json({ error: "Not found" }, { status: 404 });
  } catch (error) {
    if (error instanceof MacroConflictError) return NextResponse.json({ error: error.message }, { status: 409 });
    if (error instanceof MacroWebsiteError) return NextResponse.json({ error: error.message }, { status: 404 });
    throw error;
  }
}

export async function DELETE(_req: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const access = await requireSupportMember("editMacros");
  if (access.error) return access.error;
  return (await deleteMacro(access.workspaceId, (await params).id))
    ? NextResponse.json({ ok: true })
    : NextResponse.json({ error: "Not found" }, { status: 404 });
}
