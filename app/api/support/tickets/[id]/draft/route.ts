import type { NextRequest } from "next/server";
import { runConversationAssist } from "@/lib/support/assist-route";
import { draftReply } from "@/lib/support-bot/assist";

/** Drafts a reply to the visitor's latest message for the teammate to edit. Nothing is stored or sent. */
export async function POST(req: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  return runConversationAssist(req, params, "reply", ({ tenant, ticketId, displayName, call }) =>
    draftReply(tenant, ticketId, displayName, call),
  );
}
