import { type NextRequest } from "next/server";
import { requireSupportMember } from "@/lib/support/access";
import { openStream, workspaceChannel, ticketChannel } from "@/lib/support/live";
import { openTicket } from "@/lib/support/typing";

export const dynamic = "force-dynamic";

/**
 * Change signals for an open inbox. Only the signal travels: the page then asks the pulse route, which does its own
 * checks. The workspace is the signed-in member's own, so another workspace's changes never reach this stream.
 */
export async function GET(req: NextRequest) {
  const access = await requireSupportMember();
  if (access.error) return access.error;
  // The open conversation is listened to for the visitor's typing dots.
  const ticketId = await openTicket(access, req.nextUrl.searchParams.get("ticket"));
  return openStream({
    channels: [workspaceChannel(access.workspaceId), ...(ticketId ? [ticketChannel(ticketId)] : [])],
    signal: req.signal,
  });
}
