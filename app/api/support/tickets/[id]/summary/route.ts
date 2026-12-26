import type { NextRequest } from "next/server";
import { runConversationAssist } from "@/lib/support/assist-route";
import { summarizeConversation, summaryView } from "@/lib/support-bot/assist";

/** Writes a summary of the conversation for the team and keeps it on the conversation. */
export async function POST(req: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  return runConversationAssist(req, params, "summary", async ({ tenant, ticketId, userId, call }) => {
    const stored = await summarizeConversation(tenant, ticketId, userId, call);
    return { summary: summaryView(stored, stored.messageCount) };
  });
}
