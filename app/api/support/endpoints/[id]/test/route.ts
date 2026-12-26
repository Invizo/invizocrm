import { NextResponse, type NextRequest } from "next/server";
import { endpointAccess, endpointErrorResponse, slackEndpoint } from "@/lib/support/endpoint-access";
import { sendTestEvent } from "@/lib/support/event-delivery";

/** Sends a made-up event now and reports what the receiver answered. */
export async function POST(_req: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const access = await endpointAccess();
  if (access.error) return access.error;
  try {
    return NextResponse.json(await sendTestEvent(await slackEndpoint(access.workspaceId, (await params).id)));
  } catch (error) {
    return endpointErrorResponse(error);
  }
}
