import type { BulkResult, SkipReason } from "@/lib/support/bulk-text";
import { workspaceDb } from "@/lib/db";
import { agentLoad } from "@/lib/support/assignment";
import { notifyAssigned } from "@/lib/support/notifications";
import { ESCALATED_TAG, canHandle, type SupportPermissions } from "@/lib/support/permissions";
import { requireTenant } from "@/lib/support/tenant";
import { normalizeTags } from "@/lib/support/ticket-rules";
import { assignTicket, changeStatus, setTags, snoozeTicket } from "@/lib/support/tickets";
import { snoozeTimeError } from "@/lib/support/views";
import { supportPeople } from "@/lib/support/websites";

export const BULK_MAX = 100;

export type BulkAction =
  | { action: "solve" }
  | { action: "reopen" }
  /** `assigneeId` null takes the conversations off whoever holds them. */
  | { action: "assign"; assigneeId: string | null; confirmOverCapacity?: boolean }
  | { action: "tag"; tag: string }
  | { action: "snooze"; until: Date };

export { SKIP_TEXT, bulkSummary, type BulkResult, type SkipReason } from "@/lib/support/bulk-text";

export class BulkError extends Error {
  constructor(
    message: string,
    readonly status: 400 | 403 | 409,
    readonly extra: Record<string, unknown> = {},
  ) {
    super(message);
    this.name = "BulkError";
  }
}

type Row = {
  id: string;
  websiteId: number;
  status: "OPEN" | "PENDING" | "SOLVED";
  assigneeId: string | null;
  tags: string[];
  channel: string;
};

/** Why this member's action leaves this conversation alone, or null when it applies. The same checks as the single-conversation route. */
export function skipReason(action: BulkAction, perms: SupportPermissions, userId: string, ticket: Row): SkipReason | null {
  if (!canHandle(perms, userId, ticket)) return "not_yours";
  switch (action.action) {
    case "solve":
      return ticket.status === "SOLVED" ? "already" : null;
    case "reopen":
      return ticket.status === "OPEN" ? "already" : null;
    case "assign":
      return ticket.assigneeId === action.assigneeId ? "already" : null;
    case "tag":
      return ticket.tags.includes(action.tag) ? "already" : null;
    case "snooze":
      return ticket.status === "SOLVED" ? "solved" : null;
  }
}

/**
 * Applies one action to many conversations of a workspace. Each conversation is checked on its own: the ones the member may
 * change are changed, the rest are counted by reason. An id from another workspace, or outside `websiteIds`, reads as not found.
 */
export async function bulkUpdate(input: {
  workspaceId: string;
  websiteIds: number[];
  userId: string;
  permissions: SupportPermissions;
  ids: string[];
  action: BulkAction;
  now?: Date;
}): Promise<BulkResult> {
  const db = workspaceDb(input.workspaceId);
  const { workspaceId, userId, permissions } = input;
  const ids = [...new Set(input.ids)];
  if (!ids.length) throw new BulkError("Select at least one conversation.", 400);
  if (ids.length > BULK_MAX) throw new BulkError(`Select ${BULK_MAX} conversations at most.`, 400);
  let action = input.action;

  if (action.action === "tag") {
    const [tag] = normalizeTags([action.tag]);
    if (!tag) throw new BulkError("Type a tag to add.", 400);
    // Escalation has its own route so the conversation reaches someone who can take it.
    if (tag === ESCALATED_TAG && permissions.escalate)
      throw new BulkError("Pass it upward so the conversation reaches the right person", 403);
    action = { action: "tag", tag };
  }
  if (action.action === "snooze") {
    const problem = snoozeTimeError(action.until, input.now);
    if (problem) throw new BulkError(problem, 400);
  }
  let assigneeName: string | null = null;
  if (action.action === "assign" && action.assigneeId && action.assigneeId !== userId) {
    if (!permissions.assignOthers) throw new BulkError("Your role cannot assign conversations to other people", 403);
    const member = await db.membership.findFirst({
      where: { ...supportPeople(workspaceId), userId: action.assigneeId },
      select: { user: { select: { name: true, email: true } } },
    });
    if (!member) throw new BulkError("That person is not on your team", 400);
    assigneeName = member.user.name ?? member.user.email ?? "That agent";
  }

  const rows: Row[] = await db.supportTicket.findMany({
    where: { id: { in: ids }, workspaceId, websiteId: { in: input.websiteIds }, isSpam: false },
    select: { id: true, websiteId: true, status: true, assigneeId: true, tags: true, channel: true },
  });
  const skipped = new Map<SkipReason, number>();
  const skip = (reason: SkipReason, count = 1) => skipped.set(reason, (skipped.get(reason) ?? 0) + count);
  if (rows.length < ids.length) skip("not_found", ids.length - rows.length);
  const todo: Row[] = [];
  for (const row of rows) {
    const reason = skipReason(action, permissions, userId, row);
    if (reason) skip(reason);
    else todo.push(row);
  }

  // Capacity never blocks a manual assignment; the assigner confirms once for the whole batch.
  if (action.action === "assign" && assigneeName && action.assigneeId && !action.confirmOverCapacity) {
    const chats = todo.length;
    const load = chats ? await agentLoad(workspaceId, action.assigneeId) : null;
    if (load && load.open + chats > load.capacity) {
      throw new BulkError(`${assigneeName} has ${load.open} of ${load.capacity} open`, 409, {
        code: "over_capacity",
        open: load.open,
        capacity: load.capacity,
        adding: chats,
        name: assigneeName,
      });
    }
  }

  let changed = 0;
  for (const row of todo) {
    const tenant = requireTenant({ workspaceId, websiteId: row.websiteId });
    try {
      if (action.action === "solve") await changeStatus(tenant, row.id, "SOLVED");
      else if (action.action === "reopen") await changeStatus(tenant, row.id, "OPEN");
      else if (action.action === "tag")
        await setTags(tenant, row.id, [
          ...new Set([
            ...((await db.supportTicket.findUnique({ where: { id: row.id }, select: { tags: true } }))?.tags ?? row.tags),
            action.tag,
          ]),
        ]);
      else if (action.action === "snooze") await snoozeTicket(tenant, row.id, action.until, userId, input.now);
      else {
        await assignTicket(tenant, row.id, action.assigneeId);
        await notifyAssigned({
          workspaceId,
          websiteId: row.websiteId,
          ticketId: row.id,
          assigneeId: action.assigneeId,
          byUserId: userId,
        });
      }
      changed += 1;
    } catch {
      // Deleted or changed under us between the read and the write: the rest of the batch still goes through.
      skip("not_found");
    }
  }
  return { changed, skipped: [...skipped].map(([reason, count]) => ({ reason, count })) };
}
