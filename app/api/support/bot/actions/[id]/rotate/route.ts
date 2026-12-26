import { NextResponse, type NextRequest } from "next/server";
import { rotateActionSecret } from "@/lib/support-bot/actions/manage";
import { actionAccess, actionErrorResponse, NO_STORE } from "@/lib/support-bot/actions/route-helpers";

/** A new signing secret, shown once. The old one stops working at once. */
export async function POST(req: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const access = await actionAccess(req.nextUrl.searchParams.get("websiteId"));
  if (access.error) return access.error;
  try {
    return NextResponse.json(await rotateActionSecret(access.tenant, (await params).id), { headers: NO_STORE });
  } catch (error) {
    return actionErrorResponse(error);
  }
}
