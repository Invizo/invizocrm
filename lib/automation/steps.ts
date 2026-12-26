import type { Prisma } from "@prisma/client";
import { mergeRoles } from "@/lib/access/permissions";
import type { RecordNow } from "@/lib/automation/facts";
import { planSend } from "@/lib/automation/send";
import { settable, type Step } from "@/lib/automation/types";
import type { Tx } from "@/lib/db";
import { recordChange, type Actor } from "@/lib/history/record";
import { definitionFor } from "@/lib/records/definitions";
import { change, checked, rematch, type By, type Links, type Row } from "@/lib/records/engine";
import { notify } from "@/lib/records/notifications";
import { enqueueDelivery, EVENT_API_VERSION, newEventId } from "@/lib/support/events";

/** What a step will do, worked out before anything changes. A trial run stops here. */
export type Plan = {
  state: "done" | "skipped" | "failed";
  code: string;
  values?: Record<string, string>;
  /** The field the step changes, see `StepResult`. */
  field?: string;
  /** Does it, inside the transaction that also moves the run on. The answer is work for after the commit. */
  act?: () => Promise<void | (() => Promise<void>)>;
};
export type About = {
  workspaceId: string;
  runId: string;
  index: number;
  ruleId: string;
  ruleName: string;
  chain: string[];
};

const MINUTE = 60_000;
const skipped = (code: string, values?: Record<string, string>): Plan[] => [{ state: "skipped", code, values }];

export const actorOf = (about: Pick<About, "runId" | "ruleName">): Actor => ({
  kind: "AUTOMATION",
  id: about.runId,
  name: about.ruleName,
});

/** Rules are made by admins and act for the workspace, so they reach every record of it. */
async function byRule(db: Tx, about: About): Promise<By> {
  const { country, currency } = await db.workspace.findFirstOrThrow({ select: { country: true, currency: true } });
  return {
    ...{ workspaceId: about.workspaceId, actor: actorOf(about), defaultTeamId: null, workspace: { country, currency } },
    access: { userId: "", admin: true, rights: mergeRoles([]), teamIds: [], teamUserIds: [], removeCreated: false },
  };
}

const member = (db: Tx, userId: string) =>
  db.membership.findFirst({ where: { userId, deactivatedAt: null }, select: { userId: true, user: { select: { name: true } } } });

async function changeRecord(db: Tx, about: About, record: RecordNow, input: Record<string, unknown>, links: Links = {}) {
  const by = await byRule(db, about);
  const definition = definitionFor(record.type)!;
  const model = db[definition.model] as unknown as { findFirstOrThrow(args: object): Promise<Row> };
  const before = await model.findFirstOrThrow({ where: { id: record.id } });
  await change(db, by, definition, before, checked(by, definition, input, true), links);
  return () => rematch(by, definition, [record.id]);
}

/** Works out one step for a record. Throws only for what nobody foresaw. */
export async function planStep(db: Tx, about: About, record: RecordNow, step: Step): Promise<Plan[]> {
  const { workspaceId } = about;
  const actor = actorOf(about);
  switch (step.do) {
    case "wait":
      return [{ state: "done", code: "waited", values: { minutes: String(step.minutes) } }];

    case "task": {
      const person = step.who === "agent" ? record.agentIds[0] : step.who;
      const found = person ? await member(db, person) : null;
      if (!found) return skipped(step.who === "agent" ? "no_agent" : "person_gone");
      if (!record.home) return skipped("no_home");
      const { home } = record;
      return [
        {
          ...{ state: "done", code: "task_made", values: { name: step.name, who: found.user.name }, field: "nextStep" },
          act: async () => {
            const task = await db.task.create({
              data: {
                ...{ workspaceId, name: step.name, kind: step.call ? "call" : "task", assignedToId: found.userId },
                ...{ dueAt: new Date(Date.now() + step.minutes * MINUTE), recordType: home.type, recordId: home.id },
              },
            });
            await recordChange(db, workspaceId, actor, "created", { type: "task", id: task.id, label: task.name });
            const about = { recordType: "task", recordId: task.id, label: task.name };
            await notify(db, workspaceId, actor, [found.userId], "assigned", about);
          },
        },
      ];
    }

    case "assign": {
      const found = await member(db, step.who);
      if (!found) return skipped("person_gone");
      const values = { who: found.user.name };
      if (record.agentIds.includes(found.userId)) return skipped("already", values);
      return [
        {
          ...{ state: "done", code: "assigned", values, field: "agent" },
          act: () => changeRecord(db, about, record, {}, { assignedToId: found.userId }),
        },
      ];
    }

    case "field": {
      const field = settable(record.type).find((entry) => entry.name === step.field);
      if (!field) return skipped("field_gone");
      const values = { field: field.label, name: field.name, value: step.value, choice: field.options ? "yes" : "" };
      const value = step.value === "" ? null : ["money", "number"].includes(field.kind) ? Number(step.value) : step.value;
      if (String(record.values[step.field] ?? "") === step.value) return skipped("already_set", values);
      return [
        {
          ...{ state: "done", code: "field_set", values, field: step.field },
          act: () => changeRecord(db, about, record, { [step.field]: value }),
        },
      ];
    }

    case "tag": {
      const tags = (record.values.tags as string[] | null) ?? [];
      const has = tags.some((tag) => tag.toLowerCase() === step.tag.toLowerCase());
      const values = { tag: step.tag };
      if (has !== step.remove) return skipped(step.remove ? "tag_missing" : "tag_there", values);
      const next = step.remove ? tags.filter((tag) => tag.toLowerCase() !== step.tag.toLowerCase()) : [...tags, step.tag];
      return [
        {
          ...{ state: "done", code: step.remove ? "tag_removed" : "tag_added", values, field: "tags" },
          act: () => changeRecord(db, about, record, { tags: next }),
        },
      ];
    }

    case "notify": {
      const wanted =
        step.who === "agent"
          ? record.agentIds
          : step.who === "admins"
            ? (await db.membership.findMany({ where: { kind: "ADMIN", deactivatedAt: null } })).map((entry) => entry.userId)
            : [step.who];
      const found = await db.membership.findMany({
        where: { userId: { in: wanted }, deactivatedAt: null },
        select: { userId: true, user: { select: { name: true } } },
      });
      if (!found.length) return skipped(step.who === "agent" ? "no_agent" : "person_gone");
      const subject = { recordType: record.type === "offer" ? "deal" : record.type, recordId: record.id };
      if (record.type === "offer") subject.recordId = record.home!.id;
      return [
        {
          ...{ state: "done", code: "told", values: { who: found.map((entry) => entry.user.name).join(", "), text: step.text } },
          act: () => {
            const ids = found.map((entry) => entry.userId);
            return notify(db, workspaceId, actor, ids, "rule_note", { ...subject, label: `${step.text}: ${record.label}` });
          },
        },
      ];
    }

    case "send":
      return planSend(db, { ...about, actor }, record, step);

    case "rule": {
      const other = await db.rule.findFirst({ where: { id: step.ruleId, recordType: record.type } });
      if (!other) return skipped("rule_gone");
      const values = { name: other.name };
      const { startRun, stopRuns } = await import("@/lib/automation/run");
      if (step.act === "stop") {
        const where = { ruleId: other.id, recordType: record.type, recordId: record.id, status: "WAITING" };
        if (!(await db.ruleRun.count({ where }))) return skipped("nothing_to_stop", values);
        return [
          { ...{ state: "done", code: "rule_stopped", values }, act: () => stopRuns(db, where, "other_rule", about.ruleName) },
        ];
      }
      if (!other.enabled) return skipped("rule_off", values);
      return [
        {
          ...{ state: "done", code: "rule_started", values },
          act: async () => {
            const occasion = `run:${about.runId}:${about.index}`;
            const cause = { on: "rule" as const, at: new Date().toISOString(), by: about.ruleName };
            await startRun(db, other, { occasion, record, cause, chain: about.chain });
          },
        },
      ];
    }

    case "webhook": {
      const endpoint = await db.supportEventEndpoint.findFirst({ where: { id: step.endpointId, kind: "webhook", active: true } });
      if (!endpoint) return skipped("endpoint_gone");
      return [
        {
          ...{ state: "done", code: "hook_sent", values: { name: endpoint.name } },
          act: async () => {
            const eventId = newEventId();
            const payload = {
              ...{ id: eventId, type: "rule.reached", created: new Date().toISOString(), apiVersion: EVENT_API_VERSION },
              data: {
                rule: { id: about.ruleId, name: about.ruleName, run: about.runId },
                record: { type: record.type, id: record.id, name: record.label },
              },
            };
            const delivery = await db.supportEventDelivery.create({
              data: {
                ...{ workspaceId, endpointId: endpoint.id, eventId, eventType: "rule.reached" },
                payload: payload as Prisma.InputJsonValue,
              },
            });
            await enqueueDelivery({ workspaceId, deliveryId: delivery.id, delayMs: 2000 }).catch(() => undefined);
          },
        },
      ];
    }
  }
}
