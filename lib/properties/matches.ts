import type { Match, MatchState, Property } from "@prisma/client";
import { z } from "zod";
import { may, readableWhere } from "@/lib/access/permissions";
import { workspaceTx, type Tx } from "@/lib/db";
import { recordChange } from "@/lib/history/record";
import { conflict, forbidden, invalid, notFound } from "@/lib/http/errors";
import { cardPrice } from "@/lib/properties/card-words";
import { homeBlock } from "@/lib/mail/home-block";
import { mailBody } from "@/lib/mail/layout";
import type { MatchDetail } from "@/lib/properties/matching";
import { coversOf, isLive } from "@/lib/properties/rules";
import { mailPerson, mayContact } from "@/lib/records/consent";
import { DEFINITIONS } from "@/lib/records/definitions";
import { factsOf, findReadable, mayRead, type By } from "@/lib/records/engine";
import { settings } from "@/lib/settings/env";

export const MATCH_STATES = ["NEW", "SUGGESTED", "INTERESTED", "VIEWING", "DECLINED"] as const satisfies readonly MatchState[];

export type MatchView = {
  id: string;
  score: number;
  details: MatchDetail[];
  state: MatchState;
  reason: string | null;
  /** Set when a declined property is suggested again, with what it was before. */
  returned: { why: "price" | "status"; before: string | null } | null;
  sentAt: string | null;
  property: {
    id: string;
    name: string;
    area: string | null;
    status: string;
    price: string | null;
    currency: string;
    purpose: Property["purpose"];
    photo: string | null;
  };
  request: { id: string; name: string; contact: { id: string; name: string } | null };
  canWork: boolean;
};

async function viewsOf(db: Tx, by: By, matches: Match[]): Promise<MatchView[]> {
  const properties = await db.property.findMany({
    where: { AND: [{ id: { in: matches.map((match) => match.propertyId) } }, readableWhere(by.access, "property")] },
  });
  const requests = await db.request.findMany({
    where: { AND: [{ id: { in: matches.map((match) => match.requestId) } }, readableWhere(by.access, "request")] },
  });
  const contacts = await db.contact.findMany({
    where: { AND: [{ id: { in: requests.map((request) => request.contactId) } }, readableWhere(by.access, "contact")] },
    select: { id: true, name: true },
  });
  const covers = await coversOf(
    db,
    properties.map((property) => property.id),
  );
  const mayPrice = mayRead(by.access, DEFINITIONS.properties, "price");
  return matches.flatMap((match) => {
    const property = properties.find((entry) => entry.id === match.propertyId);
    const request = requests.find((entry) => entry.id === match.requestId);
    if (!property || !request) return [];
    const { id, name, area, city, status, price, currency, purpose } = property;
    const then = match.declinedAt as { price: string | null; status: string } | null;
    const why = match.returned as "price" | "status" | null;
    return {
      id: match.id,
      score: match.score,
      details: match.details as unknown as MatchDetail[],
      state: match.state,
      reason: match.reason,
      returned: why && then ? { why, before: then[why] } : null,
      sentAt: match.sentAt?.toISOString() ?? null,
      property: {
        ...{ id, name, status, currency, purpose, area: area ?? city, photo: covers.get(id) ?? null },
        price: mayPrice && price ? String(price) : null,
      },
      request: {
        id: request.id,
        name: request.name,
        contact: contacts.find((contact) => contact.id === request.contactId) ?? null,
      },
      canWork: may(by.access, "request", "edit", factsOf(request as never)),
    };
  });
}

/** Matches of a request or a property, the best first. Declined ones come last. */
export async function listMatches(by: By, slug: "requests" | "properties", id: string): Promise<MatchView[]> {
  return workspaceTx(by.workspaceId, async (db) => {
    await findReadable(db, by.access, DEFINITIONS[slug], id);
    const matches = await db.match.findMany({
      where: slug === "requests" ? { requestId: id } : { propertyId: id },
      orderBy: [{ score: "desc" }, { createdAt: "desc" }],
      take: 200,
    });
    const views = await viewsOf(db, by, matches);
    return [...views.filter((view) => view.state !== "DECLINED"), ...views.filter((view) => view.state === "DECLINED")];
  });
}

export const matchChange = z.object({ state: z.enum(MATCH_STATES), reason: z.string().trim().max(500).default("") });

export async function changeMatch(by: By, id: string, { state, reason }: z.infer<typeof matchChange>): Promise<void> {
  if (state === "DECLINED" && !reason) throw invalid("Check the marked fields.", { reason: "Write down why." });
  await workspaceTx(by.workspaceId, async (db) => {
    const match = await db.match.findFirst({ where: { id }, include: { property: true } });
    if (!match) throw notFound("This match");
    const request = await findReadable(db, by.access, DEFINITIONS.requests, match.requestId);
    await findReadable(db, by.access, DEFINITIONS.properties, match.propertyId);
    if (!may(by.access, "request", "edit", factsOf(request))) throw forbidden();
    const { price, status, name } = match.property;
    await db.match.update({
      where: { id },
      data: {
        state,
        reason: state === "DECLINED" ? reason : null,
        ...(state === "DECLINED" && { declinedAt: { price: price ? String(price) : null, status }, returned: null }),
      },
    });
    const subject = { type: "request", id: request.id, label: request.name };
    const changes = { match: { from: null, to: [name, state.toLowerCase(), reason].filter(Boolean).join(", ") } };
    await recordChange(db, by.workspaceId, by.actor, "updated", subject, changes);
  });
}

// ------------------------------------------------------------------------------------------------ Sending homes

export type SendCheck = { to: string | null; blocked: "no_email" | "no_consent" | "no_access" | null };

async function sendFacts(db: Tx, by: By, requestId: string) {
  const request = await findReadable(db, by.access, DEFINITIONS.requests, requestId);
  const mayEdit = may(by.access, "request", "edit", factsOf(request));
  const contact = await findReadable(db, by.access, DEFINITIONS.contacts, String(request.contactId)).catch(() => null);
  const to = contact && mayRead(by.access, DEFINITIONS.contacts, "emails") ? ((contact.emails as string[])[0] ?? null) : null;
  const blocked =
    !contact || !mayEdit ? "no_access" : !to ? "no_email" : (await mayContact(db, "EMAIL", to)) ? null : "no_consent";
  return { request, contact, check: { to, blocked } satisfies SendCheck };
}

/** Whether homes can be sent to this contact, and why not. */
export const checkSend = (by: By, requestId: string): Promise<SendCheck> =>
  workspaceTx(by.workspaceId, async (db) => (await sendFacts(db, by, requestId)).check);

export const sendInput = z.object({
  matchIds: z.array(z.string().max(40)).min(1, "Choose at least one property.").max(10, "Send up to ten at once."),
  subject: z.string().trim().min(1, "Enter a subject.").max(200),
  message: z.string().trim().min(1, "Write a message.").max(5000),
});

async function homesFor(db: Tx, by: By, requestId: string, input: z.infer<typeof sendInput>) {
  const matches = await db.match.findMany({
    where: { id: { in: input.matchIds }, requestId },
    include: { property: true },
    orderBy: { score: "desc" },
  });
  if (matches.length !== new Set(input.matchIds).size) throw notFound("One of these matches");
  for (const { property } of matches) {
    await findReadable(db, by.access, DEFINITIONS.properties, property.id);
    if (!isLive(property.status)) throw conflict("not_live", `${property.name} is no longer available.`);
  }
  const covers = await coversOf(
    db,
    matches.map((match) => match.propertyId),
  );
  const { name: agency } = await db.workspace.findFirstOrThrow({ select: { name: true } });
  const blocks = matches.map(({ property }) => {
    // The same rule as on the public page: a hidden street stays hidden.
    const place = [property.hideAddress ? null : property.name, property.area, property.city].filter(Boolean).join(", ");
    const price = cardPrice(
      { price: property.price?.toString() ?? null, currency: property.currency, purpose: property.purpose },
      "en",
      "{price} a month",
    );
    const page = `${settings().APP_URL}/homes/${property.publicSlug}`;
    const photo = covers.get(property.id);
    return homeBlock({ photo, place, price, url: page });
  });
  const content = { title: input.subject, paragraphs: input.message.split(/\n{2,}/), blocks };
  return { matches, body: mailBody({ ...content, footer: `Sent by ${by.actor.name}, ${agency}` }) };
}

/** The finished email, as the contact will see it. */
export const previewSend = (by: By, requestId: string, input: z.infer<typeof sendInput>): Promise<{ html: string }> =>
  workspaceTx(by.workspaceId, async (db) => {
    await sendFacts(db, by, requestId);
    return { html: (await homesFor(db, by, requestId, input)).body.html };
  });

/** Sends chosen homes to the contact. Runs only when an agent presses Send. */
export async function sendMatches(by: By, requestId: string, input: z.infer<typeof sendInput>): Promise<void> {
  await workspaceTx(
    by.workspaceId,
    async (db) => {
      const { request, check } = await sendFacts(db, by, requestId);
      if (check.blocked === "no_consent") throw conflict("no_consent", "This person does not want emails.");
      if (check.blocked === "no_email") throw conflict("no_email", "This contact has no email address.");
      if (check.blocked || !check.to) throw forbidden();
      const { matches, body } = await homesFor(db, by, requestId, input);
      const ids = { in: matches.map((match) => match.id) };
      await db.match.updateMany({ where: { id: ids }, data: { sentAt: new Date() } });
      await db.match.updateMany({ where: { id: ids, state: "NEW" }, data: { state: "SUGGESTED" } });
      const subject = { type: "request", id: request.id, label: request.name };
      const changes = { homes: { from: null, to: matches.map((match) => match.property.name) } };
      await recordChange(db, by.workspaceId, by.actor, "sent", subject, changes);
      await mailPerson(
        db,
        by.workspaceId,
        { to: check.to, subject: input.subject, ...body },
        { purpose: "matches", by: by.actor, record: { type: "contact", id: String(request.contactId) } },
      );
    },
    { timeout: 40_000 },
  );
}
