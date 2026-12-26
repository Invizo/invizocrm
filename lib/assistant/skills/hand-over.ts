import type { z } from "zod";
import { handOverInput, passedOnNote, type Needs } from "@/lib/assistant/skills/people";
import type { Talk } from "@/lib/assistant/skills/talk";
import { ChatError, requestPerson, type Handoff } from "@/lib/support/chat";
import { appendMessage } from "@/lib/support/tickets";

/** Passes the conversation to the team: the agent of the home first, then the people responsible for the website. */
export async function handOver(
  talk: Talk,
  input: z.input<typeof handOverInput>,
): Promise<Needs | { done: true; handoff: Handoff }> {
  const { reason, summary, email } = handOverInput.parse(input);
  const tenant = { workspaceId: talk.workspaceId, websiteId: talk.websiteId };
  try {
    const handoff = await requestPerson(tenant, talk.visitorKey, talk.ticketId, { email });
    await appendMessage(tenant, talk.ticketId, { authorType: "NOTE", body: passedOnNote(reason, summary) });
    return { done: true, handoff };
  } catch (error) {
    if (error instanceof ChatError && error.code === "email_required") return { done: false, needs: ["email"] };
    throw error;
  }
}
