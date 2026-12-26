import type { BranchFilter } from "@/lib/workspace/branches";
import type { Tx } from "@/lib/db";
import { visitorName } from "@/lib/support/format";
import { plainText } from "@/lib/support/markdown";
import { canHandle, HANDED_OFF_TAG, levelOfMember, supportPermissions, type RoleOverrides } from "@/lib/support/permissions";

/** A conversation in which the visitor wrote last. */
export type WaitingChat = {
  ticketId: string;
  leadId: string | null;
  contactId: string | null;
  propertyId: string | null;
  name: string;
  phone: string | null;
  since: Date;
  said: string;
  /** Why a colleague is needed, when the assistant could not go on. */
  why: "conversation" | "assistant_down" | "passed_on";
  agentId: string | null;
};

/** The assistant is given this long to answer before a new conversation counts as waiting for someone. */
const ASSISTANT_TIME = 2 * 60_000;
const DOWN = ["model_error", "rate_limited", "disabled"];

type Written = { authorType: string; body: string; createdAt: Date; attachments: unknown };

const fromBot = (message: Written) =>
  message.authorType === "SYSTEM" && Boolean((message.attachments as { bot?: unknown } | null)?.bot);

/**
 * The message a colleague still owes an answer to. The first one since the last answer, but what the chatbot already
 * answered does not count as waiting: someone it handed over waits from their latest message.
 */
function firstUnanswered(newestFirst: Written[]): Written | null {
  let waiting: Written | null = null;
  let answered = false;
  for (const message of newestFirst) {
    if (message.authorType === "AGENT") break;
    if (fromBot(message)) answered = true;
    if (message.authorType !== "VISITOR") continue;
    if (waiting && answered) break;
    waiting = message;
  }
  return waiting;
}

export async function waitingChats(
  db: Tx,
  userId: string,
  now: Date,
  whose: { all: boolean; ids: string[]; nobody: boolean; branch?: BranchFilter } = { all: false, ids: [userId], nobody: true },
): Promise<WaitingChat[]> {
  const member = await db.membership.findFirst({
    where: { userId, deactivatedAt: null },
    select: { kind: true, supportLevel: true, workspace: { select: { supportRoles: true } } },
  });
  const level = member && levelOfMember(member);
  if (!level) return [];
  const permissions = supportPermissions(level, member.kind === "ADMIN", member.workspace.supportRoles as RoleOverrides);
  const tickets = await db.supportTicket.findMany({
    where: {
      status: "OPEN",
      isSpam: false,
      AND: [
        whose.all ? {} : { OR: [{ assigneeId: { in: whose.ids } }, ...(whose.nobody ? [{ assigneeId: null }] : [])] },
        whose.branch?.tickets ?? {},
        { OR: [{ snoozedUntil: null }, { snoozedUntil: { lte: now } }] },
      ],
    },
    orderBy: { lastActivityAt: "asc" },
    take: 200,
    select: {
      id: true,
      leadId: true,
      contactId: true,
      propertyId: true,
      assigneeId: true,
      tags: true,
      requesterName: true,
      requesterEmail: true,
      requesterPhone: true,
      messages: {
        where: { authorType: { not: "NOTE" } },
        orderBy: { createdAt: "desc" },
        take: 50,
        select: { authorType: true, body: true, createdAt: true, attachments: true },
      },
    },
  });
  const open = tickets.filter((ticket) => canHandle(permissions, userId, ticket));
  const turns = await db.botTurn.findMany({
    where: { ticketId: { in: open.map((ticket) => ticket.id) } },
    orderBy: { createdAt: "asc" },
    select: { ticketId: true, reason: true },
  });
  const lastReason = new Map(turns.map((turn) => [turn.ticketId, turn.reason]));
  return open.flatMap(({ messages, id, requesterName, requesterEmail, requesterPhone, assigneeId, tags, ...links }) => {
    const message = firstUnanswered(messages);
    if (!message) return [];
    const passed = tags.includes(HANDED_OFF_TAG);
    const down = DOWN.includes(lastReason.get(id) ?? "");
    if (assigneeId === null && !passed && !down && now.getTime() - message.createdAt.getTime() < ASSISTANT_TIME) return [];
    const why = down ? ("assistant_down" as const) : passed ? ("passed_on" as const) : ("conversation" as const);
    const name = visitorName({ requesterName, requesterEmail, requesterPhone });
    const said = plainText(message.body).slice(0, 300);
    return [{ ...links, ticketId: id, name, phone: requesterPhone, since: message.createdAt, said, why, agentId: assigneeId }];
  });
}

/** When a colleague last wrote to each lead or contact in a conversation, by `lead:<id>` and `contact:<id>`. */
export async function lastWritten(db: Tx, ids: string[]): Promise<Map<string, Date>> {
  if (!ids.length) return new Map();
  const tickets = await db.supportTicket.findMany({
    where: { OR: [{ leadId: { in: ids } }, { contactId: { in: ids } }] },
    select: {
      leadId: true,
      contactId: true,
      messages: { where: { authorType: "AGENT" }, orderBy: { createdAt: "desc" }, take: 1, select: { createdAt: true } },
    },
  });
  const last = new Map<string, Date>();
  for (const { leadId, contactId, messages } of tickets)
    for (const key of [leadId && `lead:${leadId}`, contactId && `contact:${contactId}`]) {
      const at = messages[0]?.createdAt;
      const before = key ? last.get(key) : undefined;
      if (key && at && (!before || before < at)) last.set(key, at);
    }
  return last;
}
