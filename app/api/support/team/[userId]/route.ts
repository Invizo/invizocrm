import { NextResponse, type NextRequest } from "next/server";
import { readJson } from "@/lib/http/body";
import { requireSupportMember } from "@/lib/support/access";
import { changeSupportLevel, removeSupportMember } from "@/lib/support/team";

type Params = { params: Promise<{ userId: string }> };

/** The new level applies on the member's next request. */
export async function PATCH(req: NextRequest, { params }: Params) {
  const access = await requireSupportMember("manageTeam");
  if (access.error) return access.error;
  const body = (await readJson(req).catch(() => null)) as { level?: unknown } | null;
  const result = await changeSupportLevel(access, (await params).userId, body?.level);
  return result.ok ? NextResponse.json(result) : NextResponse.json({ error: result.message }, { status: result.status });
}

export async function DELETE(_req: NextRequest, { params }: Params) {
  const access = await requireSupportMember("manageTeam");
  if (access.error) return access.error;
  const result = await removeSupportMember(access, (await params).userId);
  return result.ok ? NextResponse.json(result) : NextResponse.json({ error: result.message }, { status: result.status });
}
