import { z } from "zod";
import { actorOf, readSpeaker, saveSpeaker, SOURCES, within, type Speaker, type Talk } from "@/lib/assistant/skills/talk";
import { askCallback, stopCalls } from "@/lib/calendar/callbacks";
import { workspaceTx, type Tx } from "@/lib/db";
import { chatLanguage } from "@/lib/i18n/visitor-words";
import { diff, recordChange } from "@/lib/history/record";
import { writeConsent } from "@/lib/records/consent";
import { DEFINITIONS, LEAD_WANTS } from "@/lib/records/definitions";
import { addOutsideLead } from "@/lib/records/leads";
import { toInternational } from "@/lib/records/values";

/** What is still missing before a skill can do its work. The assistant asks for it, one thing at a time. */
export type Needs = { done: false; needs: ("name" | "contact" | "phone" | "email")[]; wrong?: "email" | "phone" };

const words = (longest: number) => z.string().trim().max(longest).nullish();
export const contactInput = z.object({ name: words(120), email: words(200), phone: words(60) });
export const leadInput = contactInput.extend({
  wants: z.enum(LEAD_WANTS).nullish(),
  budget: z.coerce.number().positive().max(1e12).nullish(),
  areas: z.array(z.string().trim().min(1).max(100)).max(10).default([]),
  /** When they want to move, in their own words. */
  timeline: words(200),
  /** What they are looking for, in their own words. */
  message: words(2000),
});
export type LeadInput = z.input<typeof leadInput>;

const EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
type Given = { name?: string | null; email?: string | null; phone?: string | null };

/** What the conversation knows plus what was said now. A detail that is already known is not replaced. */
async function complete(db: Tx, speaker: Speaker, given: Given): Promise<Speaker | Needs> {
  const email = speaker.email || given.email?.toLowerCase() || null;
  if (email && !EMAIL.test(email)) return { done: false, needs: ["email"], wrong: "email" };
  const { country } = await db.workspace.findFirstOrThrow({ select: { country: true } });
  const phone = speaker.phone || (given.phone ? toInternational(given.phone, country) : null);
  if (given.phone && !phone) return { done: false, needs: ["phone"], wrong: "phone" };
  return { ...speaker, name: speaker.name || given.name || null, email, phone };
}

/** Who is speaking, with what they said now, or what is still missing. Nothing is saved. */
export async function whoIsIt(
  talk: Talk,
  given: z.input<typeof contactInput>,
  need: "contact" | "phone" = "contact",
): Promise<Needs | { done: true; name: string | null; email: string | null; phone: string | null }> {
  return workspaceTx(talk.workspaceId, async (db) => {
    const said = contactInput.parse(given);
    const speaker = await complete(db, await readSpeaker(db, talk), said);
    if ("done" in speaker) return speaker;
    const { name, email } = speaker;
    if (need === "phone") {
      const { country } = await db.workspace.findFirstOrThrow({ select: { country: true } });
      // Someone who names another number wants to be called there.
      const phone = (said.phone && toInternational(said.phone, country)) || speaker.phone;
      return phone ? { done: true, name, email, phone } : { done: false, needs: ["phone"] };
    }
    if (!name) return { done: false, needs: ["name"] };
    return email || speaker.phone ? { done: true, name, email, phone: speaker.phone } : { done: false, needs: ["contact"] };
  });
}

/**
 * Finds or creates the person of this conversation. A conversation has one lead, however often this runs. Someone with
 * the email or number of a known contact stays a separate lead: only a teammate decides that they are the same.
 * `likely` is what they want going by what they do, and never replaces what they said.
 */
export async function personIn(
  db: Tx,
  talk: Talk,
  input: LeadInput,
  { nameless = false, likely }: { nameless?: boolean; likely?: LeadInput["wants"] } = {},
): Promise<Needs | { done: true; speaker: Speaker & { name: string }; person: { type: "lead" | "contact"; id: string } }> {
  const { name: _name, email: _email, phone: _phone, wants, budget, areas, timeline, message } = leadInput.parse(input);
  const before = await readSpeaker(db, talk);
  const speaker = await complete(db, before, input);
  if ("done" in speaker) return speaker;
  const { name, email, phone } = speaker;
  if (!name && !nameless) return { done: false, needs: ["name"] };
  if (!email && !phone) return { done: false, needs: ["contact"] };
  const label = name || phone || email!;
  const known = { ...speaker, name: label };
  const said = {
    ...(wants && { wants }),
    ...(budget && { budget }),
    ...(areas.length && { areas }),
    ...(timeline && { timeline }),
  };
  const actor = actorOf(talk);

  if (known.contactId) {
    await saveSpeaker(db, talk, { name, email, phone });
    return { done: true, speaker: known, person: { type: "contact", id: known.contactId } };
  }
  const lead = known.leadId ? await db.lead.findFirst({ where: { id: known.leadId, erasedAt: null } }) : null;
  if (lead) {
    await saveSpeaker(db, talk, { name, email, phone });
    // Once an agent works with the lead, what they wrote down counts more than what a chat understood.
    const open = lead.status === "NEW" || lead.status === "CONTACTED";
    // Before anyone knew the name, the lead was called by its number or address.
    const unnamed = lead.name === lead.phone || lead.name === lead.email;
    // The same words with more after them are what the person went on to say; a teammate's text stays.
    const goesOn = message && message.startsWith(lead.message ?? "");
    const after = await db.lead.update({
      where: { id: lead.id },
      data: {
        ...{ email: lead.email || email, phone: lead.phone || phone },
        ...(open && !lead.wants && likely && { wants: likely }),
        ...(open && said),
        ...(open && goesOn && { message }),
        ...(name && unnamed && { name }),
      },
    });
    const changes = diff(lead, after, ["name", "email", "phone", "wants", "budget", "areas", "timeline", "message"]);
    if (Object.keys(changes).length)
      await recordChange(db, talk.workspaceId, actor, "updated", { type: "lead", id: lead.id, label: after.name }, changes);
    return { done: true, speaker: known, person: { type: "lead", id: lead.id } };
  }
  const workspace = await db.workspace.findFirstOrThrow({ select: { id: true, country: true } });
  const property = known.propertyId
    ? await db.property.findFirst({ where: { id: known.propertyId }, select: { id: true, assignedToId: true } })
    : null;
  const { id } = await addOutsideLead(db, workspace, actor, {
    values: {
      name: label,
      email,
      phone,
      ...(likely && { wants: likely }),
      ...said,
      message: message || null,
      source: SOURCES[talk.channel].lead,
    },
    propertyId: property?.id ?? null,
    propertyAgentId: property?.assignedToId,
    through: await throughOf(db, talk),
    language: await chatLanguage(db, talk.ticketId),
  });
  await saveSpeaker(db, talk, { name, email, phone, leadId: id });
  return { done: true, speaker: { ...known, leadId: id }, person: { type: "lead", id } };
}

export type SavedLead = Needs | { done: true; name: string; email: string | null; phone: string | null };

export const saveLead = (talk: Talk, input: LeadInput): Promise<SavedLead> =>
  within(talk, async (db) => {
    const found = await personIn(db, talk, input);
    if (!found.done) return found;
    const { name, email, phone } = found.speaker;
    return { done: true, name, email, phone };
  });

// ------------------------------------------------------------------------------------------------ Calls

export const callbackInput = contactInput.extend({ wanted: words(200), reason: words(500) });
export type CallbackInput = z.input<typeof callbackInput>;

/** `consentText` is the wording the person agreed to. It comes from the screen or call they saw it in, not from the model. */
export const requestCallback = (
  talk: Talk,
  input: CallbackInput,
  { consentText, requestKey }: { consentText: string; requestKey?: string },
): Promise<Needs | { done: true; phone: string }> =>
  within(talk, async (db) => {
    const { wanted, reason, ...given } = callbackInput.parse(input);
    if (!(await readSpeaker(db, talk)).phone && !given.phone) return { done: false, needs: ["phone"] };
    // Someone can ask for a call without saying who they are.
    const found = await personIn(db, talk, given, { nameless: true });
    if (!found.done) return found;
    const { speaker, person } = found;
    const { country } = await db.workspace.findFirstOrThrow({ select: { country: true } });
    const phone = (given.phone && toInternational(given.phone, country)) || speaker.phone!;
    await askCallback(db, actorOf(talk), {
      ...{ workspaceId: talk.workspaceId, websiteId: talk.websiteId, source: talk.channel, ticketId: talk.ticketId },
      ...{ person: { ...person, name: speaker.name }, phone, wanted, reason, consentText, requestKey },
      ...{ propertyId: speaker.propertyId, assignedToId: await callerFor(db, speaker, person) },
    });
    return { done: true, phone };
  });

/** Who should call: the agent of the home, then of the person, then whoever holds the conversation. */
async function callerFor(db: Tx, speaker: Speaker, person: { type: "lead" | "contact"; id: string }): Promise<string | null> {
  const property = speaker.propertyId
    ? await db.property.findFirst({ where: { id: speaker.propertyId }, select: { assignedToId: true } })
    : null;
  const owner = await db[person.type as "lead"].findFirst({ where: { id: person.id }, select: { assignedToId: true } });
  const wanted = [property?.assignedToId, owner?.assignedToId, speaker.assigneeId].filter((id): id is string => Boolean(id));
  const active = await db.membership.findMany({
    where: { userId: { in: wanted }, deactivatedAt: null },
    select: { userId: true },
  });
  return wanted.find((id) => active.some((member) => member.userId === id)) ?? null;
}

/** "Do not call me": the number of this conversation is blocked for people and for the voice agent. */
export const blockNumber = (talk: Talk, input: { phone?: string | null } = {}): Promise<Needs | { done: true; phone: string }> =>
  within(talk, async (db) => {
    const speaker = await complete(db, await readSpeaker(db, talk), { phone: input.phone });
    if ("done" in speaker) return speaker;
    const { phone, leadId, contactId } = speaker;
    if (!phone) return { done: false, needs: ["phone"] };
    const actor = actorOf(talk);
    const by = { workspaceId: talk.workspaceId, actor };
    const refusal = { channel: "CALL" as const, allowed: false, source: SOURCES[talk.channel].lead };
    const contact = contactId ? await db.contact.findFirst({ where: { id: contactId } }) : null;
    const lead = leadId ? await db.lead.findFirst({ where: { id: leadId } }) : null;
    if (contact) await writeConsent(db, by, DEFINITIONS.contacts, contact, refusal);
    else if (lead) await writeConsent(db, by, DEFINITIONS.leads, lead, refusal);
    await stopCalls(db, actor, talk.workspaceId, phone);
    return { done: true, phone };
  });

// ------------------------------------------------------------------------------------------------ Handing over

export const HANDOVER_REASONS = [
  "asked",
  "complaint",
  "offer_or_price",
  "contract",
  "legal",
  "viewing",
  "privacy",
  "other",
] as const;
export const handOverInput = z.object({
  reason: z.enum(HANDOVER_REASONS).default("asked"),
  /** What the person wants and what was said so far, for the teammate who takes over. */
  summary: z.string().trim().max(800).default(""),
  email: words(200),
});
const REASON_WORDS: Record<HandOverReason, string> = {
  ...{ asked: "They asked for a person.", complaint: "A complaint.", offer_or_price: "An offer or the price." },
  ...{ contract: "Contract terms.", legal: "A legal question.", viewing: "A viewing.", privacy: "Their personal data." },
  other: "It needs a person.",
};

export type HandOverReason = (typeof HANDOVER_REASONS)[number];

/** What the team reads about a conversation the assistant passes on. */
export const passedOnNote = (reason: HandOverReason, summary: string) =>
  [`The chatbot passed this on. ${REASON_WORDS[reason]}`, summary].filter(Boolean).join("\n\n");

/** The website and number a conversation came through, which decide its branch when home and area do not. */
async function throughOf(db: Tx, talk: Talk) {
  const ticket = await db.supportTicket.findFirst({
    where: { id: talk.ticketId },
    select: { channelNumber: { select: { number: true } } },
  });
  return { websiteId: talk.websiteId, number: ticket?.channelNumber?.number };
}
