import { NextResponse } from "next/server";
import { requireSupportMember } from "@/lib/support/access";
import { TestLimitError } from "@/lib/support/event-delivery";
import { EndpointError, getEndpoint } from "@/lib/support/event-endpoints";

/** Who may manage outgoing events: a member who can edit support settings. */
export const endpointAccess = () => requireSupportMember("editSettings");

/** The Slack connection with this id. Webhooks carry CRM records, so only admins reach them, under Developers. */
export async function slackEndpoint(workspaceId: string, id: string) {
  const row = await getEndpoint(workspaceId, id);
  if (row.kind !== "slack") throw new EndpointError("That connection no longer exists.", 404);
  return row;
}

/** The response for an error the endpoint code raises on purpose; anything else is rethrown. */
export function endpointErrorResponse(error: unknown) {
  if (error instanceof EndpointError)
    return NextResponse.json({ error: error.message, field: error.field }, { status: error.status });
  if (error instanceof TestLimitError) return NextResponse.json({ error: error.message }, { status: 429 });
  throw error;
}
