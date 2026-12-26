import type { Tx } from "@/lib/db";
import { addDays, momentOf } from "@/lib/calendar/time";
import { definitionFor } from "@/lib/records/definitions";
import { factOf, type Condition, type RuleType } from "@/lib/automation/types";

type Value = string | number | string[] | null;
export type RecordNow = {
  type: RuleType;
  id: string;
  label: string;
  agentIds: string[];
  values: Record<string, Value>;
  /** Moments a rule can wait for, already as a point in time. */
  moments: Record<string, Date | null>;
  /** The record tasks and messages belong to: rules about viewings and offers have none of their own. */
  home: { type: "lead" | "contact" | "company" | "property" | "request" | "deal"; id: string } | null;
};

const MORNING = 9 * 60;
const plain = (value: unknown): Value => {
  if (value === null || value === undefined) return null;
  if (Array.isArray(value)) return value.map(String);
  if (value instanceof Date) return value.toISOString();
  if (typeof value === "number") return value;
  return String(value);
};
/** A day without a time counts from the morning there. */
const morningOf = (day: Date | null, timeZone: string) =>
  day && momentOf(addDays(day.toISOString().slice(0, 10), 0), MORNING, timeZone);

/** The record as it is now, or null when it is gone or erased. */
export async function recordNow(db: Tx, type: RuleType, id: string): Promise<RecordNow | null> {
  const { timeZone } = await db.workspace.findFirstOrThrow({ select: { timeZone: true } });
  if (type === "event") {
    const row = await db.event.findFirst({ where: { id } });
    if (!row) return null;
    const contactId = row.contactIds[0];
    return {
      ...{ type, id, label: row.name, agentIds: row.agentIds },
      values: {
        ...{ eventType: row.type, eventStatus: row.status, interest: row.interest, feedback: row.feedback },
        agent: row.agentIds,
      },
      moments: { startsAt: row.startsAt, endsAt: row.endsAt },
      home: row.dealId
        ? { type: "deal", id: row.dealId }
        : contactId
          ? { type: "contact", id: contactId }
          : row.leadId
            ? { type: "lead", id: row.leadId }
            : row.propertyId
              ? { type: "property", id: row.propertyId }
              : null,
    };
  }
  if (type === "offer") {
    const row = await db.offer.findFirst({ where: { id }, include: { deal: true } });
    if (!row) return null;
    const agentIds = row.deal.assignedToId ? [row.deal.assignedToId] : [];
    return {
      ...{ type, id, label: row.deal.name, agentIds },
      values: { offerStatus: row.status, amount: Number(row.amount), agent: agentIds },
      moments: { expiresAt: row.expiresAt, createdAt: row.createdAt },
      home: { type: "deal", id: row.dealId },
    };
  }
  const definition = definitionFor(type)!;
  const model = db[definition.model] as unknown as { findFirst(args: object): Promise<Record<string, unknown> | null> };
  const row = await model.findFirst({ where: { id } });
  if (!row || row.erasedAt) return null;
  const agentIds = typeof row.assignedToId === "string" ? [row.assignedToId] : [];
  const values: Record<string, Value> = { agent: agentIds };
  for (const field of definition.fields)
    values[field.name] =
      ["money", "number", "decimal"].includes(field.kind) && row[field.name] !== null
        ? Number(row[field.name])
        : plain(row[field.name]);
  values.nextStep = await nextStepOf(db, type, id);
  if (type === "deal")
    values.outcome =
      (await db.stage.findFirst({ where: { id: String(row.stageId) }, select: { outcome: true } }))?.outcome ?? null;
  const day = (name: string) => morningOf((row[name] as Date | null | undefined) ?? null, timeZone);
  return {
    ...{ type, id, label: String(row.name), agentIds, values },
    moments: {
      createdAt: row.createdAt as Date,
      ...(type === "deal" && { stageSince: row.stageSince as Date, closeOn: day("closeOn") }),
      ...(type === "request" && { moveDate: day("moveDate") }),
    },
    home: { type: definition.type as "lead", id },
  };
}

/** The next open task or planned appointment. */
async function nextStepOf(db: Tx, type: RuleType, id: string): Promise<string | null> {
  const task = await db.task.findFirst({
    where: { recordType: type, recordId: id, doneAt: null, step: null },
    select: { name: true },
  });
  if (task) return task.name;
  const theirs =
    type === "deal" ? { dealId: id } : type === "lead" ? { leadId: id } : type === "contact" ? { contactIds: { has: id } } : null;
  if (!theirs) return null;
  const event = await db.event.findFirst({
    where: { ...theirs, status: "PLANNED", endsAt: { gt: new Date() } },
    select: { name: true },
  });
  return event?.name ?? null;
}

const lower = (value: unknown) => String(value).trim().toLowerCase();

/** Whether one condition holds. */
export function holds(record: Pick<RecordNow, "type" | "values">, { field, op, value }: Condition): boolean {
  if (!factOf(record.type, field)) return false;
  const now = record.values[field] ?? null;
  const known = now !== null && now !== "" && !(Array.isArray(now) && !now.length);
  switch (op) {
    case "empty":
      return !known;
    case "filled":
      return known;
    case "over":
      return typeof now === "number" && now > Number(value);
    case "under":
      return typeof now === "number" && now < Number(value);
    default: {
      const same = Array.isArray(now) ? now.some((entry) => lower(entry) === lower(value)) : known && lower(now) === lower(value);
      return op === "is" || op === "has" ? same : !same;
    }
  }
}
/** All conditions must hold. `except` names what the rule itself changed on the way. */
export const fits = (
  record: Pick<RecordNow, "type" | "values">,
  conditions: readonly Condition[],
  except: readonly string[] = [],
) => conditions.every((entry) => except.includes(entry.field) || holds(record, entry));
