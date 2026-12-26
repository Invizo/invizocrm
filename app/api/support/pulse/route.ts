import { NextResponse, type NextRequest } from "next/server";
import { requireSupportMember } from "@/lib/support/access";
import { getWebsites } from "@/lib/support/websites";
import { inboxPulse, openTicket } from "@/lib/support/typing";

/** `websites` is the website filter of the open inbox as ids; ids of another workspace are dropped, and none means every website. */
export async function GET(req: NextRequest) {
  const access = await requireSupportMember();
  if (access.error) return access.error;
  const own = (await getWebsites(access.workspaceId)).map((website) => website.id);
  const asked = (req.nextUrl.searchParams.get("websites") ?? "")
    .split(",")
    .map(Number)
    .filter((id) => own.includes(id));
  const ticket = await openTicket(access, req.nextUrl.searchParams.get("ticket"));
  return NextResponse.json(
    await inboxPulse({ workspaceId: access.workspaceId, websiteIds: asked.length ? asked : own }, ticket, access.userId),
    { headers: { "Cache-Control": "no-store" } },
  );
}
