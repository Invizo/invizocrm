import type { ActorKind, Prisma } from "@prisma/client";
import { signalChange } from "@/lib/automation/signals";
import type { Tx } from "@/lib/db";
import { RECORD_EVENT_KINDS } from "@/lib/support/event-types";
import { queueRecordEvent } from "@/lib/webhooks/queue-event";

/** Who did something. People come from the session; the chatbot, voice agent and visitors from their own code. */
/** `via` names the AI app connection a person acted through. */
/** `feed` is the listing source that writes. Its new homes start no rules and tell no agent, because they come by the hundred. */
export type Actor = { kind: ActorKind; id: string | null; name: string; via?: string; feed?: string };
/** Who did it, as the history names them: the person, and the AI app when they acted through one. */
export const actorWords = (entry: { actorName: string; via?: string | null }) =>
  entry.via ? `${entry.actorName} through ${entry.via}` : entry.actorName;
export const SYSTEM_ACTOR: Actor = { kind: "SYSTEM", id: null, name: "InvizoCRM" };

export type HistoryAction =
  | "created"
  | "updated"
  | "assigned"
  | "deleted"
  | "restored"
  | "archived"
  | "exported"
  | "imported"
  | "import_undone"
  | "moved_in"
  | "move_undone"
  | "merged"
  | "erased"
  | "cancelled"
  | "completed"
  | "sent"
  | "emailed"
  | "messaged"
  | "whatsapp_opened"
  | "reopened"
  | "converted"
  | "linked"
  | "unlinked"
  | "invited"
  | "joined"
  | "deactivated"
  | "reactivated"
  | "removed"
  | "password_link"
  | "two_step_off"
  | "logged_in_as"
  | "session_ended"
  | "settings";

export type Changes = Record<string, { from: unknown; to: unknown }>;
export type HistorySubject = { type: string; id: string; label: string };

const plain = (value: unknown): unknown => {
  if (value instanceof Date) return value.toISOString();
  // Prisma decimals.
  if (value && typeof value === "object" && "toFixed" in value) return String(value);
  return value ?? null;
};

/** Fields whose value differs, compared as stored. */
export function diff(before: Record<string, unknown>, after: Record<string, unknown>, fields = Object.keys(after)): Changes {
  const changes: Changes = {};
  for (const field of fields) {
    const from = plain(before[field]);
    const to = plain(after[field]);
    if (JSON.stringify(from) !== JSON.stringify(to)) changes[field] = { from, to };
  }
  return changes;
}

const TOLD = new Set<string>(RECORD_EVENT_KINDS);

/** Call inside the transaction that makes the change, so one cannot happen without the other. */
export async function recordChange(
  tx: Tx,
  workspaceId: string,
  actor: Actor,
  action: HistoryAction,
  subject: HistorySubject,
  changes: Changes = {},
): Promise<void> {
  await tx.changeEntry.create({
    data: {
      workspaceId,
      actorKind: actor.kind,
      actorId: actor.id,
      actorName: actor.name,
      via: actor.via ?? null,
      action,
      recordType: subject.type,
      recordId: subject.id,
      recordLabel: subject.label.slice(0, 200),
      changes: changes as Prisma.InputJsonValue,
    },
  });
  // Webhooks hear about the main records, and rules may listen to them.
  if (TOLD.has(subject.type)) await queueRecordEvent(tx, workspaceId, action, subject, changes);
  await signalChange(tx, workspaceId, actor, action, subject, changes);
}
