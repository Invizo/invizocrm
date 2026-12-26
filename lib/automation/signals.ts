import type { Prisma } from "@prisma/client";
import type { Tx } from "@/lib/db";
import type { Actor, Changes, HistoryAction, HistorySubject } from "@/lib/history/record";
import { enqueue } from "@/lib/queue/jobs";
import { RULE_TYPES, type RuleType } from "@/lib/automation/types";

/**
 * What rules listen to. A signal is written in the transaction of the change itself, and only when a rule of the
 * workspace listens to that kind of record. The worker then looks for the rules it starts (./run).
 */

const CHANGED: HistoryAction[] = [
  ...(["updated", "assigned", "restored", "archived", "completed", "reopened", "cancelled", "converted", "merged"] as const),
];
/** The commit of the change comes first; then the worker finds the signal. */
const AFTER_COMMIT_MS = 2000;

/** The names a rule uses for what the history calls differently. */
const RENAMED: Partial<Record<RuleType, Record<string, string>>> = {
  event: { status: "eventStatus", type: "eventType" },
  offer: { status: "offerStatus" },
  deal: { stage: "stageId" },
};
const EVERYWHERE: Record<string, string> = { assignedTo: "agent", agents: "agent" };

async function renamed(tx: Tx, type: RuleType, subject: HistorySubject, action: HistoryAction, changes: Changes) {
  const known: Changes = {};
  for (const [field, change] of Object.entries(changes)) known[RENAMED[type]?.[field] ?? EVERYWHERE[field] ?? field] = change;
  if (type === "event" && action === "cancelled") known.eventStatus = { from: "PLANNED", to: "CANCELLED" };
  if (type === "event" && action === "completed") known.eventStatus = { from: "PLANNED", to: "DONE" };
  // The history keeps the name of the stage; a rule knows it by its id, which survives a new name.
  if (known.stageId) {
    const deal = await tx.deal.findFirst({ where: { id: subject.id }, select: { stageId: true } });
    known.stageId = { from: known.stageId.from, to: deal?.stageId ?? null };
  }
  return known;
}

export function wakeRules(workspaceId: string, delay = 0): void {
  enqueue("rules.run", { workspaceId }, { delay, attempts: 1 }).catch((error: unknown) =>
    console.warn("[rules] could not wake the worker", error instanceof Error ? error.message : ""),
  );
}

const listened = async (tx: Tx, recordType: string) =>
  Boolean(await tx.rule.findFirst({ where: { enabled: true, recordType }, select: { id: true } }));

/** Called by `recordChange`. New homes from a listing source do not start rules. */
export async function signalChange(
  tx: Tx,
  workspaceId: string,
  actor: Actor,
  action: HistoryAction,
  subject: HistorySubject,
  changes: Changes,
): Promise<void> {
  if (!(RULE_TYPES as readonly string[]).includes(subject.type)) return;
  const kind = action === "created" ? "created" : CHANGED.includes(action) ? "changed" : null;
  if (!kind || (actor.feed && kind === "created") || !(await listened(tx, subject.type))) return;
  const known = await renamed(tx, subject.type as RuleType, subject, action, changes);
  await tx.ruleSignal.create({
    data: {
      ...{ workspaceId, recordType: subject.type, recordId: subject.id, recordLabel: subject.label.slice(0, 200), kind },
      changes: { by: actor.name, fields: known } as Prisma.InputJsonValue,
      runId: actor.kind === "AUTOMATION" ? actor.id : null,
    },
  });
  wakeRules(workspaceId, AFTER_COMMIT_MS);
}

/** A client wrote, or a call was logged. `onceKey` makes several messages of one conversation count once a day. */
export async function signalContact(
  tx: Tx,
  workspaceId: string,
  kind: "message" | "call",
  subject: HistorySubject,
  about: { by: string; result?: string; onceKey?: string },
): Promise<void> {
  if (!["lead", "contact"].includes(subject.type) || !(await listened(tx, subject.type))) return;
  const { onceKey, ...changes } = about;
  await tx.ruleSignal.create({
    data: {
      ...{ workspaceId, recordType: subject.type, recordId: subject.id, recordLabel: subject.label.slice(0, 200) },
      ...{ kind, changes, onceKey },
    },
  });
  wakeRules(workspaceId, AFTER_COMMIT_MS);
}
