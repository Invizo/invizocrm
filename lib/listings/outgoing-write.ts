import { csvLine } from "@/lib/records/csv";
import type { OutField, OutLayout } from "@/lib/listings/outgoing-shape";

export type OutHome = Record<OutField, string | number | string[] | null> &
  Record<"key" | "status" | "purpose" | "currency", string> &
  Record<"price" | "street" | "area" | "city" | "type", string | null> &
  Record<"photos" | "floorPlans" | "features", string[]>;

const TYPES = { reso: "application/json", json: "application/json", xml: "application/xml", csv: "text/csv" } as const;

/** Characters XML does not know at all would make the whole file unreadable. */
const clean = (text: string) => text.replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F\uFFFE\uFFFF]/g, "").toWellFormed();
const escapeXml = (text: string) =>
  clean(text).replace(/[&<>"]/g, (char) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" })[char]!);

const RESO_STATUS: Record<string, string> = {
  ...{ ACTIVE: "Active", UNDER_OFFER: "Active Under Contract", SOLD: "Closed", RENTED: "Closed" },
};
const RESO_UNITS: Record<string, string> = { sqm: "Square Meters", sqft: "Square Feet" };

function reso(home: OutHome) {
  const media = (urls: OutHome["photos"], category: string) =>
    ((urls ?? []) as string[]).map((MediaURL, Order) => ({ MediaURL, Order, MediaCategory: category }));
  const land = home.type === "land";
  return {
    ...{ ListingKey: home.key, ListingId: home.number ?? home.key },
    StandardStatus: RESO_STATUS[String(home.status)],
    PropertyType: land ? "Land" : home.purpose === "RENT" ? "Residential Lease" : "Residential",
    ...{ ListPrice: home.price === null ? null : Number(home.price), UnparsedAddress: home.street, SubdivisionName: home.area },
    ...{ City: home.city, PostalCode: home.postalCode, Latitude: home.latitude, Longitude: home.longitude },
    ...{ BedroomsTotal: home.bedrooms, BathroomsTotalInteger: home.bathrooms },
    ...{ LivingArea: home.interiorSize, LivingAreaUnits: RESO_UNITS[String(home.areaUnit)] ?? home.areaUnit },
    ...{ LotSizeArea: home.lotSize, LotSizeUnits: RESO_UNITS[String(home.areaUnit)] ?? home.areaUnit },
    ...{ YearBuilt: home.yearBuilt, PublicRemarks: home.description },
    ...{ ListAgentFullName: home.agentName, ListAgentDirectPhone: home.agentPhone, ListOfficeName: home.agencyName },
    ...{ OnMarketDate: String(home.publishedAt).slice(0, 10), ModificationTimestamp: home.updatedAt },
    Media: [...media(home.photos, "Photo"), ...media(home.floorPlans, "Floor Plan")],
  };
}

/** The file as the layout wants it. Same homes and layout give the same bytes, so a collector can compare them. */
export function writeFeed(layout: OutLayout, homes: readonly OutHome[]): { type: string; body: string } {
  const type = `${TYPES[layout.format]}; charset=utf-8`;
  if (layout.format === "reso") return { type, body: JSON.stringify({ value: homes.map(reso) }) };
  const said = (home: OutHome, field: OutLayout["fields"][number]) => {
    const value = field.from ? home[field.from] : null;
    if (value === null || value === "" || (Array.isArray(value) && !value.length)) return field.always || null;
    const words =
      field.from === "status" || field.from === "purpose" || field.from === "type" ? layout.values?.[field.from] : null;
    return words?.[String(value)] ?? value;
  };
  const { fields } = layout;
  if (layout.format === "csv") {
    const cell = (value: ReturnType<typeof said>) => (Array.isArray(value) ? value.join("|") : (value ?? ""));
    const lines = [fields.map((field) => field.name), ...homes.map((home) => fields.map((field) => cell(said(home, field))))];
    return { type, body: `${lines.map(csvLine).join("\r\n")}\r\n` };
  }
  if (layout.format === "json")
    return {
      type,
      body: JSON.stringify({
        [layout.root]: homes.map((home) => Object.fromEntries(fields.map((field) => [field.name, said(home, field)]))),
      }),
    };
  const tags = (home: OutHome) =>
    fields.flatMap((field) => {
      const value = said(home, field);
      if (value === null) return [];
      return (Array.isArray(value) ? value : [value]).map(
        (one) => `    <${field.name}>${escapeXml(String(one))}</${field.name}>`,
      );
    });
  const items = homes.map((home) => `  <${layout.item}>\n${tags(home).join("\n")}\n  </${layout.item}>`);
  return { type, body: `<?xml version="1.0" encoding="UTF-8"?>\n<${layout.root}>\n${items.join("\n")}\n</${layout.root}>\n` };
}
