import type { File, Property } from "@prisma/client";
import type { CrmContext } from "@/lib/access/context";
import { addDays, localTime, momentOf } from "@/lib/calendar/time";
import { workspaceDb, workspaceTx, type Tx } from "@/lib/db";
import { createDealIn } from "@/lib/deals/deals";
import { deleteStored } from "@/lib/files/upload";
import { recordChange } from "@/lib/history/record";
import { conflict } from "@/lib/http/errors";
import { keepLog } from "@/lib/properties/rules";
import { DEFINITIONS, type RecordDefinition } from "@/lib/records/definitions";
import { create, rematch, remove, type Row } from "@/lib/records/engine";

type Admin = Pick<CrmContext, "workspaceId" | "workspace" | "access" | "actor" | "defaultTeamId">;

const { leads, contacts, companies, properties, requests, deals } = DEFINITIONS;
/** In every name, so an example is recognised in each list, board and calendar, and in the history. */
const marked = (name: string) => `${name} (example)`;
const TAGS = ["Example"];

export async function hasExamples(workspaceId: string): Promise<boolean> {
  return (await workspaceDb(workspaceId).exampleRecord.count()) > 0;
}

/** One at a time in a workspace, so a second click cannot add everything twice. */
const lock = (db: Tx, workspaceId: string) =>
  db.$executeRaw`SELECT pg_advisory_xact_lock(hashtextextended(${`examples:${workspaceId}`}, 0))`;

/**
 * A small set of records that belong together, all assigned to the admin who asked for them. Nobody in it has an email
 * address and the phone numbers are ones that are never given out, so nothing can reach a real person.
 */
export async function addExamples(by: Admin): Promise<number> {
  const { workspaceId, workspace, actor } = by;
  const mine = {
    workspaceId,
    createdById: by.access.userId,
    teamIds: by.defaultTeamId ? [by.defaultTeamId] : [],
  };
  const today = localTime(new Date(), workspace.timeZone).day;
  const at = (days: number, hour: number) => momentOf(addDays(today, days), hour * 60, workspace.timeZone);
  const size = (sqft: number, sqm: number) => (workspace.areaUnit === "sqm" ? sqm : sqft);

  const made = await workspaceTx(
    workspaceId,
    async (db) => {
      await lock(db, workspaceId);
      if (await db.exampleRecord.count()) throw conflict("examples_there", "The example records are already here.");
      const marks: { recordType: string; recordId: string }[] = [];
      const mark = (recordType: string, recordId: string) => void marks.push({ recordType, recordId });
      const add = async (definition: RecordDefinition, values: Record<string, unknown> & { name: string }): Promise<Row> => {
        const row = await create(db, by, definition, { tags: TAGS, ...values, name: marked(values.name) });
        mark(definition.type, row.id);
        return row;
      };

      await add(companies, {
        name: "Quayside Lending",
        kind: "lender",
        phones: ["+13055550141"],
        address: "8 Quay Street, Riverton",
      });
      const buyer = await add(contacts, { name: "Maria Santos", phones: ["+13055550102"], types: ["buyer"] });
      const seller = await add(contacts, {
        name: "James Whitfield",
        phones: ["+13055550103"],
        types: ["seller"],
        address: "14 Orchard Road, Riverton",
      });
      const landlord = await add(contacts, { name: "Priya Nair", phones: ["+13055550104"], types: ["landlord"] });

      /** Shown as on the market, but never with a public page: see `checkPublish`. */
      const home = async (status: Property["status"], values: Record<string, unknown> & { name: string }): Promise<Row> => {
        const row = await add(properties, { city: "Riverton", ...values });
        if (status === "DRAFT") return row;
        const next = await db.property.update({ where: { id: row.id }, data: { status } });
        await keepLog(db, workspaceId, actor, row as unknown as Property, next);
        return row;
      };
      const orchard = await home("ACTIVE", {
        name: "14 Orchard Road",
        type: "house",
        purpose: "SALE",
        price: 640_000,
        area: "Old Town",
        bedrooms: 4,
        bathrooms: 2,
        interiorSize: size(2050, 190),
        lotSize: size(5600, 520),
        yearBuilt: 1994,
        features: ["Garden", "Garage"],
        ownerIds: [seller.id],
        description: "Detached house on a quiet street, with a south facing garden and a garage. The kitchen was new in 2021.",
      });
      await home("ACTIVE", {
        name: "Flat 3, 8 Mill Lane",
        type: "apartment",
        purpose: "RENT",
        price: 1850,
        area: "Harbor",
        bedrooms: 2,
        bathrooms: 1,
        interiorSize: size(780, 72),
        floor: 2,
        features: ["Balcony", "Elevator"],
        ownerIds: [landlord.id],
        description: "Second floor apartment with a balcony over the water. Free from the first of next month.",
      });
      const station = await home("DRAFT", {
        name: "27 Station Avenue",
        type: "townhouse",
        purpose: "SALE",
        price: 415_000,
        area: "Old Town",
        bedrooms: 3,
        bathrooms: 1,
        interiorSize: size(1280, 119),
      });
      const harbor = await home("UNDER_OFFER", {
        name: "5 Harbor View",
        type: "house",
        purpose: "SALE",
        price: 720_000,
        area: "Harbor",
        bedrooms: 4,
        bathrooms: 3,
        interiorSize: size(2400, 223),
        features: ["Sea view", "Terrace"],
        description: "House with a terrace that looks over the harbor.",
      });

      const caller = await add(leads, {
        name: "Daniel Reyes",
        phone: "+13055550105",
        wants: "BUY",
        budget: 650_000,
        areas: ["Old Town"],
        timeline: "Within 3 months",
        source: "website",
        message: "Is the house on Orchard Road still available? I can come by after five on weekdays.",
      });
      const owner = await add(leads, {
        name: "Sofia Lindqvist",
        phone: "+13055550106",
        wants: "SELL",
        areas: ["Harbor"],
        source: "phone",
        message: "Wants to know what the family home could sell for before the summer.",
        status: "CONTACTED",
      });
      await add(requests, {
        name: "House in Old Town for Maria Santos",
        contactId: buyer.id,
        purpose: "SALE",
        types: ["house"],
        areas: ["Old Town"],
        priceMax: 680_000,
        bedroomsMin: 3,
        financing: "approved",
      });

      // An agency may have taken out its pipelines. Then there is no stage for a deal.
      const stage = await db.stage.findFirst({ where: { outcome: "OPEN", pipeline: { is: { archivedAt: null } } } });
      if (stage) {
        const deal = async (
          name: string,
          property: Row,
          value: number,
          people: { contactId: string; part: "buyer" | "seller" }[],
        ) => {
          const input = { name: marked(name), propertyId: property.id, value, tags: TAGS, contacts: people };
          const row = await createDealIn(db, by, input);
          mark("deal", row.id);
          return row;
        };
        await deal("Sale of 14 Orchard Road", orchard, 640_000, [{ contactId: seller.id, part: "seller" }]);
        const harborDeal = await deal("Sale of 5 Harbor View", harbor, 720_000, [{ contactId: buyer.id, part: "buyer" }]);
        // Goes with its deal, so it needs no mark of its own.
        const offer = await db.offer.create({
          data: {
            ...{ workspaceId, dealId: harborDeal.id, createdById: mine.createdById, contactId: buyer.id },
            ...{ side: "buyer", status: "SUBMITTED", amount: 705_000, currency: String(harborDeal.currency) },
            offeredOn: new Date(`${today}T00:00:00Z`),
            expiresAt: at(3, 17),
            conditions: "Subject to a survey.",
          },
        });
        await recordChange(db, workspaceId, actor, "created", { type: "offer", id: offer.id, label: harborDeal.name });
      }

      const event = async (data: { type: "VIEWING" | "VALUATION"; name: string; startsAt: Date; minutes: number } & Links) => {
        const { minutes, name, ...rest } = data;
        const row = await db.event.create({
          data: {
            ...mine,
            ...rest,
            name: marked(name),
            endsAt: new Date(rest.startsAt.getTime() + minutes * 60_000),
            timeZone: workspace.timeZone,
            agentIds: [by.access.userId],
          },
        });
        mark("event", row.id);
        await recordChange(db, workspaceId, actor, "created", { type: "event", id: row.id, label: row.name });
      };
      await event({
        ...{ type: "VIEWING", name: "Viewing at 14 Orchard Road", startsAt: at(1, 11), minutes: 45 },
        ...{ propertyId: orchard.id, contactIds: [buyer.id], place: "14 Orchard Road, Riverton" },
      });
      await event({
        ...{ type: "VALUATION", name: "Valuation for Sofia Lindqvist", startsAt: at(3, 14), minutes: 60 },
        ...{ leadId: owner.id, place: "31 Bay Street, Riverton" },
      });

      const task = async (name: string, dueAt: Date, record: { recordType: string; recordId: string }) => {
        const data = { ...mine, ...record, name: marked(name), dueAt, assignedToId: by.access.userId };
        const row = await db.task.create({ data });
        mark("task", row.id);
        await recordChange(db, workspaceId, actor, "created", { type: "task", id: row.id, label: row.name });
      };
      await task("Call Daniel Reyes back", at(0, 17), { recordType: "lead", recordId: caller.id });
      await task("Order photos for 27 Station Avenue", at(2, 12), { recordType: "property", recordId: station.id });
      await db.note.create({
        data: {
          ...{ workspaceId, recordType: "contact", recordId: buyer.id, authorId: by.access.userId, authorName: actor.name },
          text: "Has a mortgage offer and wants to move before the school year starts.",
        },
      });

      await db.exampleRecord.createMany({ data: marks.map((entry) => ({ ...entry, workspaceId })) });
      return marks;
    },
    { timeout: 30_000 },
  );
  for (const definition of [properties, requests])
    await rematch(
      by,
      definition,
      made.filter((entry) => entry.recordType === definition.type).map((entry) => entry.recordId),
    );
  return made.length;
}

type Links = { propertyId?: string; leadId?: string; contactIds?: string[]; place?: string };

/**
 * Takes out what `addExamples` made and nothing else. Work of the agency that hangs on an example loses the link and
 * stays. An example contact that has become part of it, by a request or a merge, stays too and is named.
 */
export async function removeExamples(by: Admin): Promise<{ removed: number; kept: string[] }> {
  const { workspaceId, actor } = by;
  const files: File[] = [];
  const result = await workspaceTx(
    workspaceId,
    async (db) => {
      await lock(db, workspaceId);
      const marks = await db.exampleRecord.findMany();
      const idsOf = (type: string) => marks.filter((entry) => entry.recordType === type).map((entry) => entry.recordId);
      const exampleTasks = idsOf("task");
      // A step of a deal's checklist belongs to that deal. Every other task is the person's own.
      await db.task.updateMany({
        where: {
          ...{ id: { notIn: exampleTasks }, step: null },
          OR: marks.map(({ recordType, recordId }) => ({ recordType, recordId })),
        },
        data: { recordType: null, recordId: null },
      });

      let removed = 0;
      const kept: string[] = [];
      const takeOut = async (definition: RecordDefinition, rows: unknown[]) => {
        for (const row of rows as Row[]) files.push(...(await remove(db, by, definition, row)));
        removed += rows.length;
      };
      const which = (type: string) => ({ where: { id: { in: idsOf(type) } } });

      await takeOut(deals, await db.deal.findMany(which("deal")));
      await takeOut(requests, await db.request.findMany(which("request")));
      const events = await db.event.findMany(which("event"));
      const tasks = await db.task.findMany(which("task"));
      for (const [type, rows] of [["event", events] as const, ["task", tasks] as const])
        for (const { id, name } of rows) {
          await db.notification.deleteMany({ where: { recordType: type, recordId: id } });
          await recordChange(db, workspaceId, actor, "deleted", { type, id, label: name });
        }
      await db.event.deleteMany(which("event"));
      await db.task.deleteMany(which("task"));
      removed += events.length + tasks.length;
      await takeOut(properties, await db.property.findMany(which("property")));
      await takeOut(leads, await db.lead.findMany(which("lead")));
      // The requests that are left are the agency's own, and would go with the contact.
      const people = await db.contact.findMany({ ...which("contact"), include: { requests: { select: { id: true } } } });
      const used = people.filter((person) => person.requests.length || person.mergedIds.length);
      kept.push(...used.map((person) => person.name));
      await takeOut(
        contacts,
        people.filter((person) => !used.includes(person)),
      );
      await takeOut(companies, await db.company.findMany(which("company")));
      await db.exampleRecord.deleteMany();
      return { removed, kept };
    },
    { timeout: 30_000 },
  );
  await deleteStored(files);
  return result;
}
