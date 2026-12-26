import type { ConsentChannel, MessageTemplate } from "@prisma/client";
import type { RecordNow } from "@/lib/automation/facts";
import type { Plan } from "@/lib/automation/steps";
import type { SendChannel, Step } from "@/lib/automation/types";
import { answerAddress, sendingNumber } from "@/lib/channels/access";
import { filledTemplate, templateOf } from "@/lib/channels/templates";
import type { Tx } from "@/lib/db";
import { recordChange, type Actor } from "@/lib/history/record";
import { queueMessage, type Content } from "@/lib/outbox/queue";
import { LIVE } from "@/lib/properties/rules";
import { mayContact } from "@/lib/records/consent";
import { DEFINITIONS } from "@/lib/records/definitions";
import type { Row } from "@/lib/records/engine";
import { subjectsOf } from "@/lib/records/attached";
import { fillBlocks, fillText, mailBlocks, textsOf, usedFields } from "@/lib/templates/blocks";
import type { FieldName } from "@/lib/templates/fields";
import { templateFacts, type TemplateFacts } from "@/lib/templates/values";

type Person = { type: "contact" | "lead"; id: string };
type SendStep = Extract<Step, { do: "send" }>;
const CONSENT: Record<SendChannel, ConsentChannel> = { EMAIL: "EMAIL", SMS: "TEXT", WHATSAPP: "WHATSAPP" };
const DAY = 86_400_000;

/** Whom a rule writes to. A deal or home with several people is not guessed at. */
async function peopleOf(db: Tx, record: RecordNow): Promise<Person[] | "several_people"> {
  const contacts = (ids: string[]): Person[] => [...new Set(ids)].map((id) => ({ type: "contact", id }));
  const one = (ids: string[]) => (new Set(ids).size > 1 ? ("several_people" as const) : contacts(ids));
  const where = { id: record.id };
  switch (record.type) {
    case "lead":
    case "contact":
      return [{ type: record.type, id: record.id }];
    case "request":
      return contacts([(await db.request.findFirstOrThrow({ where })).contactId]);
    case "property":
      return one((await db.property.findFirstOrThrow({ where })).ownerIds);
    case "deal":
      return one((await db.dealContact.findMany({ where: { dealId: record.id } })).map((entry) => entry.contactId));
    case "offer": {
      const { contactId } = await db.offer.findFirstOrThrow({ where });
      return contacts(contactId ? [contactId] : []);
    }
    case "event": {
      const { contactIds, leadId } = await db.event.findFirstOrThrow({ where });
      return contactIds.length ? contacts(contactIds) : leadId ? [{ type: "lead", id: leadId }] : [];
    }
  }
}

/** The facts of the record, spoken to this person and nobody else around it. */
async function factsFor(db: Tx, record: RecordNow, person: Person): Promise<TemplateFacts> {
  const subject = record.type === "offer" ? record.home! : { type: record.type, id: record.id };
  const facts = await templateFacts(db, subject, record.agentIds[0] ?? null);
  if (facts.person?.id === person.id) return facts;
  const theirs = await templateFacts(db, person, record.agentIds[0] ?? null);
  const contact = Object.fromEntries(Object.entries(theirs.values).filter(([name]) => name.startsWith("contact.")));
  return { ...facts, person: theirs.person, values: { ...facts.values, ...contact } };
}

type Way = { channel: SendChannel; to: string; channelNumberId?: string };
/** The channel they last wrote on comes first; then the others. */
async function waysOf(db: Tx, workspaceId: string, person: Person, facts: TemplateFacts, step: SendStep) {
  const definition = person.type === "contact" ? DEFINITIONS.contacts : DEFINITIONS.leads;
  const row = (
    person.type === "contact"
      ? await db.contact.findFirst({ where: { id: person.id } })
      : await db.lead.findFirst({ where: { id: person.id } })
  ) as Row | null;
  const subjects = row ? await subjectsOf(db, definition, row) : [];
  const idsOf = (type: string) => subjects.filter((entry) => entry.recordType === type).map((entry) => entry.recordId);
  const talks = await db.supportTicket.findMany({
    where: {
      ...{ channel: { in: ["SMS", "WHATSAPP"] }, isSpam: false },
      OR: [{ contactId: { in: idsOf("contact") } }, { leadId: { in: idsOf("lead") } }],
    },
    orderBy: { lastActivityAt: "desc" },
    take: 20,
  });
  const order =
    step.channel === "contact"
      ? [...new Set<SendChannel>([...talks.map((talk) => talk.channel as SendChannel), "WHATSAPP", "SMS", "EMAIL"])]
      : [step.channel];
  let reason = "no_template";
  for (const channel of order) {
    if (!step.templates[channel]) continue;
    const talk = talks.find((entry) => entry.channel === channel);
    const to = channel === "EMAIL" ? facts.person?.email : talk ? answerAddress(talk) : facts.person?.phone;
    if (!to) {
      reason = "no_address";
      continue;
    }
    if (!(await mayContact(db, CONSENT[channel], to))) {
      reason = "no_consent";
      continue;
    }
    if (channel === "EMAIL") return { channel, to } satisfies Way;
    // A machine writes to a phone only when the person agreed to it or wrote there first.
    const last = talk
      ? null
      : await db.consent.findFirst({
          where: { OR: subjects, channel: CONSENT[channel] },
          orderBy: [{ createdAt: "desc" }, { id: "desc" }],
        });
    if (!talk && !last?.allowed) {
      reason = "no_consent";
      continue;
    }
    const number =
      (talk?.channelNumberId ? await sendingNumber(workspaceId, channel, talk.channelNumberId) : null) ??
      (await sendingNumber(workspaceId, channel));
    if (!number) {
      reason = "no_number";
      continue;
    }
    return { channel, to, channelNumberId: number.id } satisfies Way;
  }
  return reason;
}

type Ready = { content: Content; subject?: string; words: string } | { gap: string };
async function written(db: Tx, template: MessageTemplate, facts: TemplateFacts, sender: string): Promise<Ready> {
  if (template.channel === "WHATSAPP") {
    const { text, fields } = templateOf(template);
    const values = fields.map((field) => (facts.values[field as FieldName] ?? "").replace(/\s+/g, " ").trim());
    const missing = values.findIndex((value) => !value);
    if (missing >= 0) return { gap: fields[missing] || String(missing + 1) };
    const words = filledTemplate(text, values);
    return { content: { kind: "template", templateId: template.id, values, text: words }, words };
  }
  const blocks = fillBlocks(mailBlocks.parse(template.blocks), facts.values).map((block) =>
    block.type === "homes" && !block.ids.length && facts.propertyId ? { ...block, ids: [facts.propertyId] } : block,
  );
  const subject = fillText(template.subject ?? "", facts.values);
  const [gap] = usedFields([subject, ...textsOf(blocks)]);
  if (gap) return { gap };
  const homes = blocks.flatMap((block) => (block.type === "homes" ? block.ids : []));
  const none = blocks.some((block) => block.type === "homes" && !block.ids.length);
  if (none || (await db.property.count({ where: { id: { in: homes }, status: { in: [...LIVE] } } })) < new Set(homes).size)
    return { gap: "property.name" };
  const words = blocks.flatMap((block) => ("text" in block ? [block.text] : [])).join("\n\n");
  if (template.channel === "SMS") return { content: { kind: "text", text: words }, words };
  const replyTo = facts.values["agent.email"] ?? undefined;
  return { content: { kind: "blocks", blocks, footer: `Sent by ${sender}`, replyTo }, subject, words };
}

/** One message per person, on one channel. What cannot go out says why, and the other steps go on. */
export async function planSend(
  db: Tx,
  about: { workspaceId: string; runId: string; index: number; actor: Actor },
  record: RecordNow,
  step: SendStep,
): Promise<Plan[]> {
  const people = await peopleOf(db, record);
  if (people === "several_people") return [{ state: "skipped", code: "several_people" }];
  if (!people.length) return [{ state: "skipped", code: "no_person" }];
  const { name: agency } = await db.workspace.findFirstOrThrow({ select: { name: true } });
  const plans: Plan[] = [];
  for (const person of people) {
    const facts = await factsFor(db, record, person);
    if (!facts.person) {
      plans.push({ state: "skipped", code: "no_person" });
      continue;
    }
    const way: Way | string = await waysOf(db, about.workspaceId, person, facts, step);
    if (typeof way === "string") {
      plans.push({ state: "skipped", code: way });
      continue;
    }
    const template = await db.messageTemplate.findFirst({
      where: {
        ...{ id: step.templates[way.channel], channel: way.channel, ownerId: null },
        ...(way.channel === "WHATSAPP" && { state: "approved" }),
      },
    });
    if (!template) {
      plans.push({ state: "skipped", code: "no_template" });
      continue;
    }
    const ready = await written(db, template, facts, agency);
    if ("gap" in ready) {
      plans.push({ state: "skipped", code: "gap", values: { name: ready.gap } });
      continue;
    }
    const begins = record.moments.startsAt;
    const now = Date.now();
    // A reminder is of no use once the appointment has begun.
    const validUntil = begins && begins.getTime() > now ? begins : new Date(now + DAY);
    plans.push({
      ...{ state: "done", code: "sent", values: { channel: way.channel, template: template.name } },
      act: async () => {
        await queueMessage(db, about.workspaceId, {
          ...{ channel: way.channel, purpose: "rule", to: way.to, subject: ready.subject, content: ready.content },
          ...{ by: { id: null, name: about.actor.name }, record: person, quiet: true, validUntil },
          ...{ key: `run:${about.runId}:${about.index}:${person.id}`, runId: about.runId, templateId: template.id },
          channelNumberId: way.channelNumberId,
        });
        const changes = {
          ...(ready.subject && { subject: { from: null, to: ready.subject } }),
          message: { from: null, to: ready.words },
        };
        const label = facts.person!.name;
        const action = way.channel === "EMAIL" ? "emailed" : "messaged";
        await recordChange(db, about.workspaceId, about.actor, action, { ...person, label }, changes);
      },
    });
  }
  return plans;
}
