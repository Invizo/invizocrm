import type { Prisma, Property, Stage } from "@prisma/client";
import { z } from "zod";
import { may, permission, readableWhere, type Access } from "@/lib/access/permissions";
import { localTime } from "@/lib/calendar/time";
import { workspaceDb, workspaceTx, type Tx } from "@/lib/db";
import { readLostReasons } from "@/lib/deals/pipelines";
import { OUTCOMES, PARTS, type Part } from "@/lib/deals/words";
import type { Changes } from "@/lib/history/record";
import { conflict, forbidden, invalid, notFound } from "@/lib/http/errors";
import { coversOf } from "@/lib/properties/rules";
import { DEFINITIONS } from "@/lib/records/definitions";
import {
  change,
  checked,
  create,
  createRecord,
  dealExtras,
  factsOf,
  findReadable,
  linked,
  mayRead,
  mayWrite,
  rematch,
  updateRecord,
  viewOf,
  whereOf,
  type By,
  type Extra,
  type ListQuery,
  type RecordView,
  type Row,
} from "@/lib/records/engine";
import { recordInput } from "@/lib/records/requests";
import { checkValue } from "@/lib/records/values";

const { deals, contacts, properties } = DEFINITIONS;
const id = z.string().max(40);

export const dealInput = recordInput.extend({
  /** Everyone in the deal and what they are in it. */
  contacts: z
    .array(z.object({ contactId: id, part: z.enum(PARTS) }))
    .max(50)
    .optional(),
  /** Where a new deal starts. Without a stage it is the first one of the pipeline. */
  pipelineId: id.optional(),
  stageId: id.optional(),
});
type DealInput = z.infer<typeof dealInput>;
type Wanted = NonNullable<DealInput["contacts"]>;

async function startingStage(db: Tx, { stageId, pipelineId }: Pick<DealInput, "stageId" | "pipelineId">): Promise<Stage> {
  const stage = await db.stage.findFirst({
    where: { id: stageId, pipelineId, outcome: "OPEN", pipeline: { is: { archivedAt: null } } },
    orderBy: [{ pipeline: { position: "asc" } }, { position: "asc" }],
  });
  if (!stage) throw notFound("This stage");
  return stage;
}

const contactWords = (rows: { part: string; contact: { name: string } }[]) =>
  rows.map((row) => `${row.contact.name} (${row.part})`).sort();

/** Contacts the person cannot read stay on the deal and are not mentioned. */
async function saveContacts(db: Tx, by: By, dealId: string, wanted: Wanted): Promise<Changes> {
  const find = () => db.dealContact.findMany({ where: { dealId }, include: { contact: { select: { name: true } } } });
  const before = await find();
  const ids = [...new Set([...wanted, ...before].map((entry) => entry.contactId))];
  const readable = new Set((await linked(db, by.access, "contacts", ids)).map((entry) => entry.id));
  const same = (a: Wanted[number], b: { contactId: string; part: string }) => a.contactId === b.contactId && a.part === b.part;
  const added = wanted.filter(
    (entry, index) => !before.some((row) => same(entry, row)) && wanted.findIndex((other) => same(other, entry)) === index,
  );
  if (added.some((entry) => !readable.has(entry.contactId))) throw notFound("One of these contacts");
  const gone = before.filter((row) => readable.has(row.contactId) && !wanted.some((entry) => same(entry, row)));
  if (!added.length && !gone.length) return {};
  await db.dealContact.deleteMany({ where: { id: { in: gone.map((row) => row.id) } } });
  await db.dealContact.createMany({ data: added.map((entry) => ({ ...entry, dealId, workspaceId: by.workspaceId })) });
  return { contacts: { from: contactWords(before), to: contactWords(await find()) } };
}

/** The address of the property, else the first contact. */
async function nameFor(db: Tx, propertyId: unknown, wanted: Wanted): Promise<string> {
  const property = propertyId ? await db.property.findFirst({ where: { id: String(propertyId) }, select: { name: true } }) : null;
  const contact = !property && wanted[0] ? await db.contact.findFirst({ where: { id: wanted[0].contactId } }) : null;
  const name = property?.name ?? contact?.name;
  if (!name) throw invalid("Check the marked fields.", { name: "Enter a name, or choose a property or a contact." });
  return name;
}

function extraFor(by: By, input: Pick<DealInput, "contacts" | "stageId" | "pipelineId">): Extra {
  const wanted = input.contacts ?? [];
  let stage: Stage;
  return {
    before: async (db, values) => {
      stage = await startingStage(db, input);
      return { stageId: stage.id, name: values.name ?? (await nameFor(db, values.propertyId, wanted)) };
    },
    after: async (db, row) => ({
      stage: { from: null, to: stage.name },
      ...(await saveContacts(db, by, row.id, wanted)),
    }),
  };
}

export async function createDeal(by: By, input: DealInput): Promise<string> {
  const { contacts: wanted, stageId, pipelineId, ...fields } = input;
  return createRecord(by, deals, fields, extraFor(by, { contacts: wanted, stageId, pipelineId }));
}

/** The same inside a transaction of the caller. */
export async function createDealIn(db: Tx, by: By, input: DealInput): Promise<Row> {
  const { contacts: wanted, stageId, pipelineId, ...fields } = input;
  return create(db, by, deals, fields, extraFor(by, { contacts: wanted, stageId, pipelineId }));
}

export async function updateDeal(by: By, dealId: string, input: DealInput): Promise<void> {
  const { contacts: wanted, stageId, pipelineId, ...fields } = input;
  if (stageId || pipelineId) throw invalid("A deal changes its stage by moving it.");
  await updateRecord(by, deals, dealId, fields, wanted && ((db, row) => saveContacts(db, by, row.id, wanted)));
}

/** The deal, for someone who may change it. */
export async function findEditable(db: Tx, by: By, dealId: string): Promise<Row> {
  const row = await findReadable(db, by.access, deals, dealId);
  if (!may(by.access, "deal", "edit", factsOf(row))) throw forbidden();
  return row;
}

// ------------------------------------------------------------------------------------------------ Moving and closing

export const moveInput = z.object({
  stageId: id,
  finalPrice: z.union([z.string().max(30), z.number()]).nullish(),
  closedOn: z.string().max(30).nullish(),
  lostReason: z.string().max(100).nullish(),
  /** Won only: also set the property to Sold or Rented, with the same price and date. */
  updateProperty: z.boolean().default(false),
});

/** What a stage asks for: a price and a day when won, a reason when lost, nothing when open. */
async function closing(db: Tx, by: By, stage: Stage, input: z.infer<typeof moveInput>): Promise<Record<string, unknown>> {
  const asked = { OPEN: [], WON: ["finalPrice", "closedOn"], LOST: ["lostReason"] }[stage.outcome];
  const values: Record<string, unknown> = { finalPrice: null, closedOn: null, lostReason: null };
  if (stage.outcome === "OPEN") return values;
  if (asked.some((field) => !mayWrite(by.access, deals, field))) throw forbidden("You cannot change one of these fields.");
  const errors: Record<string, string> = {};
  for (const name of asked) {
    const field = deals.fields.find((entry) => entry.name === name)!;
    const result = checkValue({ ...field, required: true }, input[name as "finalPrice"], by.workspace.country);
    if ("error" in result) errors[name] = result.error;
    else values[name] = result.value;
  }
  if (stage.outcome === "LOST") {
    if (!errors.lostReason && !(await readLostReasons(db)).includes(String(values.lostReason)))
      errors.lostReason = "Choose a reason from the list.";
    const { timeZone } = await db.workspace.findFirstOrThrow({ select: { timeZone: true } });
    values.closedOn = new Date(localTime(new Date(), timeZone).day);
  }
  if (Object.keys(errors).length) throw invalid("Check the marked fields.", errors);
  return values;
}

/** Moves a deal to a stage, or changes how it was closed when it is in that stage already. */
export async function moveDeal(by: By, dealId: string, input: z.infer<typeof moveInput>): Promise<void> {
  const propertyId = await workspaceTx(by.workspaceId, async (db) => {
    const before = await findEditable(db, by, dealId);
    const from = await db.stage.findUniqueOrThrow({ where: { id: String(before.stageId) } });
    const stage = await db.stage.findFirst({ where: { id: input.stageId }, include: { pipeline: true } });
    if (!stage) throw conflict("stage_gone", "This stage no longer exists. Open the board again to see the stages.");
    if (stage.pipeline.archivedAt && stage.pipelineId !== from.pipelineId)
      throw conflict("pipeline_archived", "This pipeline is archived.");
    const values = await closing(db, by, stage, input);
    if (stage.id !== from.id)
      await db.deal.update({ where: { id: dealId }, data: { stageId: stage.id, stageSince: new Date() } });
    await change(db, by, deals, before, values, {}, async () =>
      stage.id === from.id ? ({} as Changes) : { stage: { from: from.name, to: stage.name } },
    );
    if (stage.outcome !== "WON" || !input.updateProperty || !before.propertyId) return null;
    const property = await findReadable(db, by.access, properties, String(before.propertyId));
    if (!may(by.access, "property", "edit", factsOf(property))) throw forbidden("You cannot change this property.");
    const day = (values.closedOn as Date).toISOString().slice(0, 10);
    const set = { status: closedStatus(property), price: values.finalPrice, currency: before.currency, closedOn: day };
    await change(db, by, properties, property, checked(by, properties, set, true), {});
    return property.id;
  });
  if (propertyId) await rematch(by, properties, [propertyId]);
}

const closedStatus = (property: Pick<Property, "purpose"> | Row) => (property.purpose === "RENT" ? "RENTED" : "SOLD");

// ------------------------------------------------------------------------------------------------ The deal's page

export type DealDetail = {
  pipeline: { id: string; name: string; archived: boolean };
  contacts: { contactId: string; name: string; part: Part; phone: string | null; email: string | null }[];
  property: {
    id: string;
    name: string;
    area: string | null;
    status: string | null;
    purpose: string | null;
    price: string | null;
    currency: string;
    photo: string | null;
    mayEdit: boolean;
  } | null;
  /** A property is linked that this person may not open. */
  hiddenProperty: boolean;
  mayCommission: boolean;
};

const text = (value: unknown): string | null => (value === null || value === undefined ? null : String(value));

export async function dealDetail(by: By, dealId: string): Promise<DealDetail> {
  const db = workspaceDb(by.workspaceId);
  const { access } = by;
  const deal = await findReadable(db, access, deals, dealId);
  const stage = await db.stage.findUniqueOrThrow({ where: { id: String(deal.stageId) }, include: { pipeline: true } });
  const people = await db.dealContact.findMany({
    where: { dealId, contact: { is: readableWhere(access, "contact") } },
    include: { contact: true },
    orderBy: { id: "asc" },
  });
  const linkedId = mayRead(access, deals, "propertyId") ? text(deal.propertyId) : null;
  const found = linkedId
    ? await db.property.findFirst({ where: { AND: [{ id: linkedId }, readableWhere(access, "property")] } })
    : null;
  const seen = (field: string) => (found && mayRead(access, properties, field) ? text((found as unknown as Row)[field]) : null);
  return {
    pipeline: { id: stage.pipelineId, name: stage.pipeline.name, archived: stage.pipeline.archivedAt !== null },
    contacts: people.map(({ contactId, part, contact }) => ({
      ...{ contactId, name: contact.name, part: part as Part },
      phone: mayRead(access, contacts, "phones") ? (contact.phones[0] ?? null) : null,
      email: mayRead(access, contacts, "emails") ? (contact.emails[0] ?? null) : null,
    })),
    property: found && {
      ...{ id: found.id, name: found.name, area: seen("area"), status: seen("status"), purpose: seen("purpose") },
      ...{ price: seen("price"), currency: found.currency },
      photo: (await coversOf(db, [found.id])).get(found.id) ?? null,
      mayEdit: may(access, "property", "edit", factsOf(found as unknown as Row)),
    },
    hiddenProperty: Boolean(linkedId && !found),
    mayCommission: permission(access, "commission"),
  };
}

// ------------------------------------------------------------------------------------------------ Board and forecast

/** One currency of one stage. Amounts of different currencies are never added together. */
export type Sum = { currency: string; total: string; weighted: string };
export type StageSum = {
  stage: { id: string; name: string; outcome: (typeof OUTCOMES)[number]; probability: number; stuckAfterDays: number | null };
  pipeline: { id: string; name: string };
  count: number;
  sums: Sum[];
};
export type BoardCard = RecordView & { property: { id: string; name: string; area: string | null } | null };
export type Board = { columns: (StageSum & { deals: BoardCard[] })[] };

/** Cards per stage. The rest is one click away in the list. */
const COLUMN = 50;

async function sumsOf(db: Tx, access: Access, where: object, stageWhere: Prisma.StageWhereInput): Promise<StageSum[]> {
  const stages = await db.stage.findMany({
    where: stageWhere,
    include: { pipeline: true },
    orderBy: [{ pipeline: { position: "asc" } }, { position: "asc" }],
  });
  const groups = await db.deal.groupBy({
    by: ["stageId", "currency"],
    where: { AND: [where, { stageId: { in: stages.map((stage) => stage.id) } }] },
    _count: { _all: true },
    _sum: { value: true, finalPrice: true },
    orderBy: { currency: "asc" },
  });
  const seesValue = mayRead(access, deals, "value");
  const seesPrice = mayRead(access, deals, "finalPrice");
  return stages.map(({ id: stageId, name, outcome, probability, stuckAfterDays, pipeline }) => {
    const own = groups.filter((group) => group.stageId === stageId);
    return {
      stage: { id: stageId, name, outcome, probability, stuckAfterDays },
      pipeline: { id: pipeline.id, name: pipeline.name },
      count: own.reduce((count, group) => count + group._count._all, 0),
      sums: !seesValue
        ? []
        : own.flatMap(({ currency, _sum: { value, finalPrice } }) => {
            // Only won deals have a final price, and every won deal has one.
            const total = (seesPrice ? finalPrice : null) ?? value;
            return total ? [{ currency, total: total.toFixed(2), weighted: total.mul(probability).div(100).toFixed(2) }] : [];
          }),
    };
  });
}

/** Per stage: how many deals match, their value and what it is worth by chance of closing. */
export async function forecast(by: By, query: ListQuery): Promise<StageSum[]> {
  return workspaceTx(by.workspaceId, async (db) => {
    const sums = await sumsOf(db, by.access, await whereOf(db, by.access, deals, query), {});
    return sums.filter((entry) => entry.count > 0);
  });
}

/** Longest in the stage first, so what is stuck is on top. Closed deals are newest first. */
export async function board(by: By, pipelineId: string, query: ListQuery): Promise<Board> {
  const { access } = by;
  return workspaceTx(by.workspaceId, async (db) => {
    if (!(await db.pipeline.findFirst({ where: { id: pipelineId } }))) throw notFound("This pipeline");
    const where = await whereOf(db, access, deals, query);
    const sums = await sumsOf(db, access, where, { pipelineId });
    const rows = new Map<string, Row[]>();
    for (const { stage, count } of sums)
      if (count)
        rows.set(
          stage.id,
          (await db.deal.findMany({
            where: { AND: [where, { stageId: stage.id }] },
            orderBy: [{ stageSince: stage.outcome === "OPEN" ? "asc" : "desc" }, { id: "asc" }],
            take: COLUMN,
          })) as unknown as Row[],
        );
    const all = [...rows.values()].flat();
    const extras = await dealExtras(db, access, all);
    const homes = new Map(
      mayRead(access, deals, "propertyId")
        ? (
            await db.property.findMany({
              where: {
                AND: [{ id: { in: all.flatMap((row) => text(row.propertyId) ?? []) } }, readableWhere(access, "property")],
              },
              select: { id: true, name: true, area: true },
            })
          ).map((home) => [home.id, { ...home, area: mayRead(access, properties, "area") ? home.area : null }])
        : [],
    );
    const card = (row: Row): BoardCard => ({
      ...{ ...viewOf(access, deals, row), ...extras(row) },
      property: homes.get(text(row.propertyId) ?? "") ?? null,
    });
    return { columns: sums.map((sum) => ({ ...sum, deals: (rows.get(sum.stage.id) ?? []).map(card) })) };
  });
}
