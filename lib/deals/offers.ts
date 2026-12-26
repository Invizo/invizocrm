import type { File, Offer, OfferStatus } from "@prisma/client";
import { z } from "zod";
import { may, mayCreate, readableWhere, type Access } from "@/lib/access/permissions";
import { systemDb, workspaceDb, workspaceTx, type Tx } from "@/lib/db";
import { addChecklist } from "@/lib/deals/checklist";
import { SIDES } from "@/lib/deals/words";
import { deleteStored, startUpload } from "@/lib/files/upload";
import { diff, recordChange, SYSTEM_ACTOR, type Actor } from "@/lib/history/record";
import { conflict, forbidden, invalid, notFound } from "@/lib/http/errors";
import { coversOf } from "@/lib/properties/rules";
import { DEFINITIONS } from "@/lib/records/definitions";
import { change, checked, factsOf, findReadable, linked, rematch, type By, type Row } from "@/lib/records/engine";
import { notify } from "@/lib/records/notifications";
import { checkValue } from "@/lib/records/values";

const { deals, properties } = DEFINITIONS;
const HOUR = 3_600_000;
/** The agents hear about an offer this long before it expires. */
const REMIND_BEFORE = 24 * HOUR;

/** Someone sees the offers of the deals they see, as far as their role lets them read offers at all. */
export const offersWhere = (access: Access) => ({
  deal: { is: { AND: [readableWhere(access, "deal"), readableWhere(access, "offer")] } },
});

export type OfferView = {
  id: string;
  dealId: string;
  answersId: string | null;
  side: string;
  status: OfferStatus;
  amount: string;
  currency: string;
  contact: { id: string; name: string } | null;
  offeredOn: string;
  expiresAt: string | null;
  conditions: string | null;
  decidedAt: string | null;
  createdAt: string;
  createdBy: string | null;
  files: { id: string; name: string; status: string }[];
  can: { edit: boolean; delete: boolean };
};
export type OfferRow = Omit<OfferView, "files"> & {
  deal: { id: string; name: string };
  property: { id: string; name: string; area: string | null; photo: string | null } | null;
};

const nameList = async (db: Tx) =>
  new Map(
    (await db.membership.findMany({ select: { userId: true, user: { select: { name: true } } } })).map((member) => [
      member.userId,
      member.user.name,
    ]),
  );

function viewOf(
  access: Access,
  offer: Offer,
  deal: Row,
  names: Map<string, string>,
  contacts: { id: string; name: string }[],
): Omit<OfferView, "files"> {
  const facts = factsOf(deal);
  return {
    ...{ id: offer.id, dealId: offer.dealId, answersId: offer.answersId, side: offer.side, status: offer.status },
    ...{ amount: String(offer.amount), currency: offer.currency, conditions: offer.conditions },
    contact: contacts.find((contact) => contact.id === offer.contactId) ?? null,
    offeredOn: offer.offeredOn.toISOString(),
    expiresAt: offer.expiresAt?.toISOString() ?? null,
    decidedAt: offer.decidedAt?.toISOString() ?? null,
    createdAt: offer.createdAt.toISOString(),
    createdBy: names.get(offer.createdById ?? "") ?? null,
    can: {
      edit: may(access, "offer", "edit", facts),
      // What was sent to the other side stays on record.
      delete: offer.status === "DRAFT" && may(access, "offer", "edit", facts),
    },
  };
}

/** The offers of one deal in the order they were made, so a chain of counter-offers reads from top to bottom. */
export async function dealOffers(by: By, dealId: string): Promise<{ offers: OfferView[]; mayAdd: boolean }> {
  return workspaceTx(by.workspaceId, async (db) => {
    const deal = await findReadable(db, by.access, deals, dealId);
    const offers = await db.offer.findMany({
      where: { AND: [{ dealId }, offersWhere(by.access)] },
      orderBy: [{ createdAt: "asc" }, { id: "asc" }],
    });
    const contacts = await linked(
      db,
      by.access,
      "contacts",
      offers.flatMap((offer) => offer.contactId ?? []),
    );
    const files = await db.file.findMany({
      where: { recordType: "offer", recordId: { in: offers.map((offer) => offer.id) }, status: { not: "UPLOADING" } },
      orderBy: { createdAt: "asc" },
    });
    const names = await nameList(db);
    return {
      offers: offers.map((offer) => ({
        ...viewOf(by.access, offer, deal, names, contacts),
        files: files
          .filter((file) => file.recordId === offer.id)
          .map(({ id, name, status }) => ({ id, name, status: status as string })),
      })),
      mayAdd: mayMake(by.access, deal),
    };
  });
}

/** One offer with its files, or "not found" when the person may not read its deal. */
export async function getOffer(by: By, offerId: string): Promise<OfferView> {
  const found = await workspaceDb(by.workspaceId).offer.findFirst({
    where: { AND: [{ id: offerId }, offersWhere(by.access)] },
    select: { dealId: true },
  });
  const offer = found && (await dealOffers(by, found.dealId)).offers.find((one) => one.id === offerId);
  if (!offer) throw notFound("This offer");
  return offer;
}

const mayMake = (access: Access, deal: Row) => mayCreate(access, "offer") && may(access, "offer", "edit", factsOf(deal));

export const offerQuery = z.object({
  state: z.enum(["open", "decided", "all"]).default("open"),
  /** Only deals the person works on. */
  mine: z.literal("1").optional(),
});
const OPEN: OfferStatus[] = ["DRAFT", "SUBMITTED"];

/** Offers of all deals. Open ones with the next expiry on top, decided ones newest first. */
export async function listOffers(by: By, { state, mine }: z.infer<typeof offerQuery>): Promise<OfferRow[]> {
  const { access } = by;
  return workspaceTx(by.workspaceId, async (db) => {
    const own = { OR: [{ assignedToId: access.userId }, { agentIds: { has: access.userId } }] };
    const offers = await db.offer.findMany({
      where: {
        AND: [
          offersWhere(access),
          ...(state === "open" ? [{ status: { in: OPEN } }] : state === "decided" ? [{ status: { notIn: OPEN } }] : []),
          ...(mine ? [{ deal: { is: own } }] : []),
        ],
      },
      include: { deal: true },
      orderBy: state === "open" ? [{ expiresAt: { sort: "asc", nulls: "last" } }, { createdAt: "asc" }] : [{ createdAt: "desc" }],
      take: 300,
    });
    const contacts = await linked(db, access, "contacts", [...new Set(offers.flatMap((offer) => offer.contactId ?? []))]);
    const places = await placesOf(
      db,
      access,
      offers.flatMap(({ deal }) => deal.propertyId ?? []),
    );
    const names = await nameList(db);
    return offers.map(({ deal, ...offer }) => ({
      ...viewOf(access, offer, deal as unknown as Row, names, contacts),
      deal: { id: deal.id, name: deal.name },
      property: places.get(deal.propertyId ?? "") ?? null,
    }));
  });
}

async function placesOf(db: Tx, access: Access, ids: string[]) {
  if (access.rights.fields.deal?.propertyId?.read === false && !access.admin) ids = [];
  const found = await db.property.findMany({
    where: { AND: [{ id: { in: [...new Set(ids)] } }, readableWhere(access, "property")] },
    select: { id: true, name: true, area: true },
  });
  const covers = await coversOf(
    db,
    found.map((home) => home.id),
  );
  return new Map(found.map((home) => [home.id, { ...home, photo: covers.get(home.id) ?? null }]));
}

// ------------------------------------------------------------------------------------------------ Making and changing

const id = z.string().max(40);
const moment = z.iso.datetime({ offset: true, error: "Choose a day and time." }).transform((value) => new Date(value));
const fields = {
  amount: z.union([z.string().max(30), z.number()]),
  side: z.enum(SIDES),
  contactId: id.nullable(),
  offeredOn: z.iso.date("Choose a day.").transform((value) => new Date(value)),
  expiresAt: moment.nullable(),
  conditions: z.string().trim().max(5000).nullable(),
};
export const offerInput = z.object({
  ...fields,
  side: fields.side.default("buyer"),
  contactId: fields.contactId.default(null),
  expiresAt: fields.expiresAt.default(null),
  conditions: fields.conditions.default(null),
  /** The offer this one answers. */
  answersId: id.optional(),
  /** A draft is not sent yet, so it neither expires nor answers anything. */
  draft: z.boolean().default(false),
});
export const offerChange = z.object(fields).partial();

function amountOf(raw: unknown, country: string): string {
  const result = checkValue({ name: "amount", kind: "money", label: "value", required: true }, raw, country);
  const error = "error" in result ? result.error : Number(result.value) > 0 ? null : "Enter an amount above zero.";
  if (error) throw invalid("Check the marked fields.", { amount: error });
  return String((result as { value: unknown }).value);
}

/** The time must still come, and a reminder makes sense only with more than a day to go. */
function deadline(expiresAt: Date | null, now = Date.now()): Pick<Offer, "expiresAt" | "remindedAt"> {
  if (expiresAt && expiresAt.getTime() <= now)
    throw invalid("Check the marked fields.", { expiresAt: "Choose a time in the future." });
  return { expiresAt, remindedAt: expiresAt && expiresAt.getTime() - now <= REMIND_BEFORE ? new Date(now) : null };
}

const subject = (offer: Pick<Offer, "id">, deal: Pick<Row, "name">) => ({ type: "offer", id: offer.id, label: deal.name });

async function checkContact(db: Tx, by: By, contactId: string | null | undefined): Promise<void> {
  if (contactId && !(await linked(db, by.access, "contacts", [contactId])).length) throw notFound("This contact");
}

export async function makeOffer(by: By, dealId: string, input: z.infer<typeof offerInput>): Promise<string> {
  const { draft, answersId, amount: raw, ...rest } = input;
  const amount = amountOf(raw, by.workspace.country);
  return workspaceTx(by.workspaceId, async (db) => {
    const deal = await findReadable(db, by.access, deals, dealId);
    if (!mayMake(by.access, deal)) throw forbidden();
    const answered = answersId ? await db.offer.findFirst({ where: { id: answersId, dealId } }) : null;
    if (answersId && !answered) throw notFound("This offer");
    if (answered && answered.status !== "SUBMITTED") throw closed();
    if (!answered) await checkContact(db, by, rest.contactId);
    const offer = await db.offer.create({
      data: {
        ...rest,
        ...(answered && { answersId, side: answered.side === "buyer" ? "seller" : "buyer", contactId: answered.contactId }),
        ...(draft ? { expiresAt: rest.expiresAt } : deadline(rest.expiresAt)),
        ...{ amount, dealId, workspaceId: by.workspaceId, createdById: by.access.userId },
        currency: answered?.currency ?? String(deal.currency),
        status: draft ? "DRAFT" : "SUBMITTED",
      },
    });
    await recordChange(db, by.workspaceId, by.actor, "created", subject(offer, deal), diff({}, offer, HISTORY));
    if (answered && !draft) await answer(db, by, answered, deal);
    return offer.id;
  });
}

const HISTORY = ["amount", "currency", "side", "status", "offeredOn", "expiresAt", "conditions"];
const closed = () => conflict("offer_closed", "This offer was answered or expired in the meantime.");

/** Sets a status only from the status it was seen in, so two people cannot decide about one offer. */
async function setStatus(
  db: Tx,
  workspaceId: string,
  actor: Actor,
  offer: Offer,
  deal: Pick<Row, "name">,
  status: OfferStatus,
  data: Partial<Pick<Offer, "expiresAt" | "remindedAt">> = {},
): Promise<void> {
  const decided = status === "SUBMITTED" ? null : new Date();
  const { count } = await db.offer.updateMany({
    where: { id: offer.id, status: offer.status },
    data: { status, decidedAt: decided, ...data },
  });
  if (!count) throw closed();
  const changes = diff(offer, { ...offer, ...data, status }, ["status", "expiresAt"]);
  await recordChange(db, workspaceId, actor, "updated", subject(offer, deal), changes);
}

const answer = (db: Tx, by: By, offer: Offer, deal: Row) => setStatus(db, by.workspaceId, by.actor, offer, deal, "COUNTERED");

async function findOffer(db: Tx, by: By, offerId: string): Promise<{ offer: Offer; deal: Row }> {
  const found = await db.offer.findFirst({ where: { AND: [{ id: offerId }, offersWhere(by.access)] }, include: { deal: true } });
  if (!found) throw notFound("This offer");
  const { deal, ...offer } = found;
  if (!may(by.access, "offer", "edit", factsOf(deal as unknown as Row))) throw forbidden();
  return { offer, deal: deal as unknown as Row };
}

/** A draft can change in every way. Once it was sent, only its deadline can; a new amount is a new offer. */
export async function changeOffer(by: By, offerId: string, input: z.infer<typeof offerChange>): Promise<void> {
  await workspaceTx(by.workspaceId, async (db) => {
    const { offer, deal } = await findOffer(db, by, offerId);
    const { amount: raw, ...rest } = input;
    if (offer.status === "DRAFT") {
      await checkContact(db, by, rest.contactId === offer.contactId ? null : rest.contactId);
      // A counter-offer keeps the side and the buyer of the offer it answers.
      const kept = offer.answersId ? { side: offer.side, contactId: offer.contactId } : {};
      const amount = raw === undefined ? undefined : amountOf(raw, by.workspace.country);
      const after = await db.offer.update({ where: { id: offerId }, data: { ...rest, ...kept, amount } });
      const changes = diff(offer, after, HISTORY);
      if (Object.keys(changes).length) await recordChange(db, by.workspaceId, by.actor, "updated", subject(offer, deal), changes);
      return;
    }
    if (!["SUBMITTED", "EXPIRED"].includes(offer.status)) throw closed();
    if (Object.keys(input).some((field) => field !== "expiresAt"))
      throw conflict("offer_sent", "This offer was sent. Record a counter-offer or a new offer for another amount.");
    if (rest.expiresAt === undefined) return;
    await setStatus(db, by.workspaceId, by.actor, offer, deal, "SUBMITTED", deadline(rest.expiresAt));
  });
}

export async function removeOffer(by: By, offerId: string): Promise<void> {
  const files = await workspaceTx(by.workspaceId, async (db): Promise<File[]> => {
    const { offer, deal } = await findOffer(db, by, offerId);
    if (offer.status !== "DRAFT") throw conflict("offer_sent", "Only a draft can be deleted. Withdraw the offer instead.");
    const where = { recordType: "offer", recordId: offerId };
    const found = await db.file.findMany({ where });
    await db.file.deleteMany({ where });
    await db.offer.delete({ where: { id: offerId } });
    await recordChange(db, by.workspaceId, by.actor, "deleted", subject(offer, deal));
    return found;
  });
  await deleteStored(files);
}

export async function startOfferFile(by: By, offerId: string, input: { name: string; size: number }) {
  await findOffer(workspaceDb(by.workspaceId), by, offerId);
  const { file, uploadUrl } = await startUpload({
    ...{ workspaceId: by.workspaceId, userId: by.access.userId, visibility: "PRIVATE" },
    ...{ recordType: "offer", recordId: offerId },
    ...input,
  });
  return { id: file.id, uploadUrl };
}

// ------------------------------------------------------------------------------------------------ Deciding

export const decision = z.object({
  action: z.enum(["submit", "accept", "reject", "withdraw"]),
  /** Accept only: also set the property to Under offer. */
  updateProperty: z.boolean().default(false),
});
export type OtherOffer = {
  id: string;
  amount: string;
  currency: string;
  side: string;
  contactName: string | null;
  deal: { id: string; name: string };
};

const FROM: Record<Exclude<z.infer<typeof decision>["action"], "submit">, OfferStatus[]> = {
  accept: ["SUBMITTED"],
  reject: ["SUBMITTED"],
  withdraw: ["SUBMITTED", "ACCEPTED"],
};
const TO = { accept: "ACCEPTED", reject: "REJECTED", withdraw: "WITHDRAWN" } as const;

/** Accepting answers with the other open offers on the same property. They stay open until someone decides. */
export async function decideOffer(
  by: By,
  offerId: string,
  { action, updateProperty }: z.infer<typeof decision>,
): Promise<{ others: OtherOffer[] }> {
  const { propertyId, others } = await workspaceTx(by.workspaceId, async (db) => {
    const { offer, deal } = await findOffer(db, by, offerId);
    const done = { propertyId: null as string | null, others: [] as OtherOffer[] };
    if (action === "submit") {
      if (offer.status !== "DRAFT") throw closed();
      const answered = offer.answersId ? await db.offer.findFirst({ where: { id: offer.answersId } }) : null;
      if (answered && answered.status !== "SUBMITTED") throw closed();
      await setStatus(db, by.workspaceId, by.actor, offer, deal, "SUBMITTED", deadline(offer.expiresAt));
      if (answered) await answer(db, by, answered, deal);
      return done;
    }
    if (!FROM[action].includes(offer.status)) throw closed();
    if (action === "accept") {
      if (!may(by.access, "deal", "edit", factsOf(deal))) throw forbidden("You cannot change this deal.");
      if (await db.offer.count({ where: { dealId: deal.id, status: "ACCEPTED" } }))
        throw conflict("offer_accepted", "This deal has an accepted offer. Withdraw that one first.");
    }
    await setStatus(db, by.workspaceId, by.actor, offer, deal, TO[action]);
    if (action !== "accept") return done;

    await change(db, by, deals, deal, { value: offer.amount, currency: offer.currency }, {});
    await addChecklist(db, by, deal);
    done.others = await otherOffers(db, by, offer, deal);
    if (updateProperty && deal.propertyId) {
      const property = await findReadable(db, by.access, properties, String(deal.propertyId));
      if (!may(by.access, "property", "edit", factsOf(property))) throw forbidden("You cannot change this property.");
      if (property.status !== "UNDER_OFFER") {
        await change(db, by, properties, property, checked(by, properties, { status: "UNDER_OFFER" }, true), {});
        done.propertyId = property.id;
      }
    }
    return done;
  });
  if (propertyId) await rematch(by, properties, [propertyId]);
  return { others };
}

async function otherOffers(db: Tx, by: By, offer: Offer, deal: Row): Promise<OtherOffer[]> {
  const same = deal.propertyId ? { deal: { is: { propertyId: String(deal.propertyId) } } } : { dealId: deal.id };
  const found = await db.offer.findMany({
    where: { AND: [{ status: "SUBMITTED", id: { not: offer.id } }, same, offersWhere(by.access)] },
    include: { deal: { select: { id: true, name: true } } },
    orderBy: { amount: "desc" },
  });
  const contacts = await linked(
    db,
    by.access,
    "contacts",
    found.flatMap((entry) => entry.contactId ?? []),
  );
  return found.map((entry) => ({
    ...{ id: entry.id, amount: String(entry.amount), currency: entry.currency, side: entry.side, deal: entry.deal },
    contactName: contacts.find((contact) => contact.id === entry.contactId)?.name ?? null,
  }));
}

// ------------------------------------------------------------------------------------------------ Deadlines

/** Runs every minute: offers past their time expire, and those with a day left are announced once. */
export async function watchDeadlines(now = new Date()): Promise<{ expired: number; reminded: number }> {
  const soon = new Date(now.getTime() + REMIND_BEFORE);
  const due = await systemDb().offer.findMany({
    where: {
      status: "SUBMITTED",
      OR: [{ expiresAt: { lte: now } }, { expiresAt: { lte: soon }, remindedAt: null }],
    },
    select: { id: true, workspaceId: true },
    take: 1000,
  });
  const count = { expired: 0, reminded: 0 };
  for (const { id: offerId, workspaceId } of due)
    await workspaceTx(workspaceId, async (db) => {
      // Read again: someone may have answered or extended it a moment ago.
      const found = await db.offer.findFirst({ where: { id: offerId, status: "SUBMITTED" }, include: { deal: true } });
      if (!found?.expiresAt) return;
      const { deal, ...offer } = found;
      const people = [deal.assignedToId, ...deal.agentIds];
      const about = { recordType: "deal", recordId: deal.id, label: deal.name };
      if (found.expiresAt <= now) {
        await setStatus(db, workspaceId, SYSTEM_ACTOR, offer, deal, "EXPIRED");
        await notify(db, workspaceId, SYSTEM_ACTOR, people, "offer_expired", about);
        count.expired += 1;
      } else if (!found.remindedAt && found.expiresAt <= soon) {
        await db.offer.update({ where: { id: offerId }, data: { remindedAt: now } });
        await notify(db, workspaceId, SYSTEM_ACTOR, people, "offer_expiring", about);
        count.reminded += 1;
      }
    });
  return count;
}
