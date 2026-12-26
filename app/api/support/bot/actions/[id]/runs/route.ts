import { NextResponse, type NextRequest } from "next/server";
import { recentRuns } from "@/lib/support-bot/actions/manage";
import { actionAccess, actionErrorResponse, NO_STORE } from "@/lib/support-bot/actions/route-helpers";

/** The last twenty runs of one action, tests included and marked. */
export async function GET(req: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const access = await actionAccess(req.nextUrl.searchParams.get("websiteId"));
  if (access.error) return access.error;
  try {
    return NextResponse.json({ runs: await recentRuns(access.tenant, (await params).id) }, { headers: NO_STORE });
  } catch (error) {
    return actionErrorResponse(error);
  }
}
