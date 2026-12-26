import assert from "node:assert/strict";
import { after, test } from "node:test";
import { createEvent, getEvent } from "@/lib/calendar/events";
import { localTime, momentOf } from "@/lib/calendar/time";
import { closeDb, systemDb, workspaceDb } from "@/lib/db";
import { moveDeal } from "@/lib/deals/deals";
import { readPipelines } from "@/lib/deals/pipelines";
import type { Locale } from "@/lib/i18n/locales";
import { formatMoney } from "@/lib/i18n/format";
import { readListing, sendEnquiry } from "@/lib/properties/public";
import { closeQueue } from "@/lib/queue/jobs";
import { DEFINITIONS } from "@/lib/records/definitions";
import { createRecord, getRecord } from "@/lib/records/engine";
import { convertLead } from "@/lib/records/leads";
import { countryChoices, isCurrency, townLine, usualIn, weekStartOf } from "@/lib/regions";
import { closeRateLimit } from "@/lib/security/rate-limit";
import { startWorkspace } from "@/lib/workspace/start";
import { contextOf, removeWorkspaces, stamp } from "@/tests/support/people";

/** `before` and `after`: ten in the morning on both sides of a change of clocks, in UTC. */
const COUNTRIES = [
  {
    ...{ country: "US", timeZone: "America/New_York", language: "en", currency: "USD", areaUnit: "sqft", weekStart: 7 },
    ...{ city: "Hartford", postalCode: "06103", town: "Hartford 06103", price: "$450,000" },
    ...{ phone: "(860) 555-0142", number: "+18605550142", days: ["2027-03-12", "2027-03-15"], hours: [15, 14] },
  },
  {
    ...{ country: "DE", timeZone: "Europe/Berlin", language: "de", currency: "EUR", areaUnit: "sqm", weekStart: 1 },
    ...{ city: "Berlin", postalCode: "10115", town: "10115 Berlin", price: "450.000\u00a0€" },
    ...{ phone: "030 901820", number: "+4930901820", days: ["2027-03-26", "2027-03-29"], hours: [9, 8] },
  },
  {
    ...{ country: "AE", timeZone: "Asia/Dubai", language: "en", currency: "AED", areaUnit: "sqft", weekStart: 1 },
    ...{ city: "Dubai", postalCode: null, town: "Dubai", price: "AED\u00a0450,000" },
    ...{ phone: "050 123 4567", number: "+971501234567", days: ["2027-03-26", "2027-03-29"], hours: [6, 6] },
  },
  {
    ...{ country: "AU", timeZone: "Australia/Sydney", language: "en", currency: "AUD", areaUnit: "sqm", weekStart: 1 },
    ...{ city: "Newtown NSW", postalCode: "2042", town: "Newtown NSW 2042", price: "A$450,000" },
    ...{ phone: "0412 345 678", number: "+61412345678", days: ["2027-04-02", "2027-04-05"], hours: [23, 0] },
  },
] as const;

const made: string[] = [];
after(async () => {
  await removeWorkspaces(...made);
  await closeQueue();
  await closeRateLimit();
  await closeDb();
});

test("every country has a currency that exists", () => {
  const wrong = countryChoices().filter(({ value }) => !isCurrency(usualIn(value).currency));
  assert.deepEqual(wrong, []);
  assert.equal(usualIn("CH").currency, "CHF");
});

for (const place of COUNTRIES) {
  test(`from enquiry to closed deal in ${place.country}`, async () => {
    const usual = usualIn(place.country);
    assert.deepEqual([usual.currency, usual.areaUnit, usual.weekStart], [place.currency, place.areaUnit, place.weekStart]);
    const user = await systemDb().user.create({ data: { name: "Ada", email: `p-${stamp()}@example.com`, emailVerified: true } });
    const workspace = await systemDb().$transaction((tx) =>
      startWorkspace(tx, {
        ...{ name: "Example homes", adminId: user.id, adminName: "Ada", timeZone: place.timeZone },
        ...{ country: place.country, currency: usual.currency, areaUnit: usual.areaUnit },
      }),
    );
    made.push(workspace);
    const db = workspaceDb(workspace);
    const ada = await contextOf(user.id, workspace);
    const { contacts, deals, leads, properties } = DEFINITIONS;

    const home = await createRecord(ada, properties, {
      ...{ name: "1 Example Street", city: place.city, price: "450000", type: "house", interiorSize: 120 },
      ...(place.postalCode ? { postalCode: place.postalCode } : {}),
    });
    const slug = `example-${stamp()}`;
    await db.property.update({
      where: { id: home },
      data: { status: "ACTIVE", publishedAt: new Date(), publicSlug: slug, assignedToId: user.id },
    });
    const listing = (await readListing(slug))!;
    assert.equal(listing.agency.areaUnit, place.areaUnit);
    assert.equal(townLine(listing.facts, listing.agency.postalCodeFirst), place.town);
    assert.equal(
      formatMoney(place.language as Locale, Number(listing.facts.price), listing.facts.currency, { maximumFractionDigits: 0 }),
      place.price,
    );

    await sendEnquiry(slug, { name: "Vera Visitor", email: "", phone: place.phone, message: "Can I see it?" } as never);
    const lead = await db.lead.findFirstOrThrow({ where: { name: "Vera Visitor" } });
    assert.equal(lead.phone, place.number);
    const pipeline = (await readPipelines(db)).find((entry) => entry.stages.some((stage) => stage.name === "Sold"))!;
    const { contactId } = await convertLead(ada, lead.id, { deal: { pipelineId: pipeline.id } });
    assert.deepEqual((await getRecord(ada, contacts, contactId)).values.phones, [place.number]);
    assert.equal((await getRecord(ada, leads, lead.id)).values.status, "CONVERTED");

    for (const [index, day] of place.days.entries()) {
      const start = momentOf(day, 600, place.timeZone);
      assert.equal(start.getUTCHours(), place.hours[index]);
      const end = new Date(start.getTime() + 1_800_000);
      const id = await createEvent(ada, {
        ...{ type: "VIEWING", startsAt: start, endsAt: end, propertyId: home, contactIds: [contactId] },
      } as never);
      assert.deepEqual(localTime(new Date((await getEvent(ada, id)).startsAt), place.timeZone), { day, minutes: 600 });
    }
    const saved = await db.workspace.findFirstOrThrow();
    assert.equal(weekStartOf(saved), place.weekStart);
    assert.equal(weekStartOf({ ...saved, weekStart: 6 }), 6, "the agency's own choice wins");

    const deal = await db.deal.findFirstOrThrow();
    const sold = pipeline.stages.find((stage) => stage.outcome === "WON")!.id;
    await db.deal.update({ where: { id: deal.id }, data: { propertyId: home } });
    await moveDeal(ada, deal.id, { stageId: sold, finalPrice: "440000", closedOn: "2027-04-20", updateProperty: true });
    const won = await getRecord(ada, deals, deal.id);
    assert.deepEqual([won.stage?.outcome, won.values.finalPrice], ["WON", "440000"]);
    assert.equal((await db.deal.findFirstOrThrow()).currency, place.currency);
  });
}
