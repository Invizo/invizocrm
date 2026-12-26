// What a run keeps, and the note that tells the team about it.
import type { Prisma } from "@prisma/client";
import type { ValuationState } from "./valuation";
import type { ViewingState } from "./viewing";

/** A run nobody comes back to stays RUNNING; the counts read it as left. */
export type RunStatus = "RUNNING" | "FINISHED" | "HANDED";
export type RunEntry =
  { chose: string } | { asked: string; answered: string; /** Set when the answer says who they are. */ detail?: Contact };
export type Contact = "name" | "email" | "phone";
export type RunState = {
  name: string;
  /** The step the run waits at. */ at: string | null;
  log: RunEntry[];
  opened: string | null;
  /** The homes shown last, which a viewing step offers. */ homes?: string[];
  /** Where a viewing or valuation step stands. */ viewing?: ViewingState | ValuationState;
  /** What the flow itself brought about, which its counts add up. */ lead?: true;
  /** A viewing or a valuation visit. */ booked?: true;
};

/** Conversations a flow is holding, or finished with nothing more from the visitor: nobody is waiting for a reply. */
export const HELD_BY_FLOW = {
  lastMessageAuthor: "SYSTEM",
  flowRun: { is: { status: { in: ["RUNNING", "FINISHED"] } } },
} satisfies Prisma.SupportTicketWhereInput;

const ENDINGS: Record<Exclude<RunStatus, "RUNNING">, string> = {
  FINISHED: "It finished.",
  HANDED: "It went to the team.",
};

export function runNote(state: RunState, status: Exclude<RunStatus, "RUNNING">) {
  const lines = state.log.map((entry) => ("chose" in entry ? `Chose: ${entry.chose}` : `${entry.asked} → ${entry.answered}`));
  return [`Chat flow “${state.name}”. ${ENDINGS[status]}`, ...lines].join("\n");
}

/**
 * Ends the conversation's running flow, if there is one, and leaves the team a note of what was chosen and answered.
 * Safe to call from anything that takes a conversation away from a flow.
 */
export async function endRun(db: Prisma.TransactionClient, ticketId: string, status: Exclude<RunStatus, "RUNNING">) {
  const run = await db.supportFlowRun.findFirst({
    where: { ticketId, status: "RUNNING" },
    select: { id: true, workspaceId: true, websiteId: true, state: true },
  });
  if (!run) return false;
  const { count } = await db.supportFlowRun.updateMany({
    where: { id: run.id, status: "RUNNING" },
    data: { status, endedAt: new Date() },
  });
  if (!count) return false;
  await db.supportMessage.create({
    data: {
      workspaceId: run.workspaceId,
      websiteId: run.websiteId,
      ticketId,
      authorType: "NOTE",
      body: runNote(run.state as unknown as RunState, status),
    },
  });
  return true;
}
