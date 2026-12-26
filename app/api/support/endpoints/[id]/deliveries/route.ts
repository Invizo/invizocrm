import { NextResponse, type NextRequest } from "next/server";
import { endpointAccess, endpointErrorResponse, slackEndpoint } from "@/lib/support/endpoint-access";
import { recentDeliveries } from "@/lib/support/event-endpoints";

/** The last 20 deliveries to one endpoint: event, result and response code. Payloads are not returned. */
export async function GET(_req: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const access = await endpointAccess();
  if (access.error) return access.error;
  try {
    const { id } = await slackEndpoint(access.workspaceId, (await params).id);
    return NextResponse.json(
      { deliveries: await recentDeliveries(access.workspaceId, id) },
      { headers: { "Cache-Control": "no-store" } },
    );
  } catch (error) {
    return endpointErrorResponse(error);
  }
}
