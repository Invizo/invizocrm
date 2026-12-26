import { NextResponse, type NextRequest } from "next/server";
import { readJson } from "@/lib/http/body";
import { requireSupportMember } from "@/lib/support/access";
import { editRoleCapabilities } from "@/lib/support/role-settings";

/** Saves the capability table for the roles sent; a role sent empty goes back to its built-in set. It applies on each member's next request. */
export async function PUT(req: NextRequest) {
  const access = await requireSupportMember("manageTeam");
  if (access.error) return access.error;
  const body = (await readJson(req).catch(() => null)) as { roles?: unknown } | null;
  const result = await editRoleCapabilities(access, body?.roles);
  if (!result.ok) return NextResponse.json({ error: result.message }, { status: result.status });
  return NextResponse.json({ ok: true, capabilities: result.capabilities });
}
