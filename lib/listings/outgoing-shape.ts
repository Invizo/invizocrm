import { z } from "zod";

/** Everything a feed can hold. Owners, notes, documents and other private facts have no name here, so no layout can ask for them. */
export const OUT_FIELDS = [
  ...(["key", "number", "status", "purpose", "type", "price", "currency"] as const),
  ...(["street", "area", "city", "postalCode", "latitude", "longitude"] as const),
  ...(["bedrooms", "bathrooms", "interiorSize", "lotSize", "areaUnit", "floor", "yearBuilt", "energyRating"] as const),
  ...(["features", "description", "photos", "floorPlans", "page"] as const),
  ...(["agentName", "agentPhone", "agencyName", "publishedAt", "updatedAt"] as const),
] as const;
export type OutField = (typeof OUT_FIELDS)[number];

export const OUT_FORMATS = ["reso", "xml", "csv", "json"] as const;
export type OutFormat = (typeof OUT_FORMATS)[number];
export const OUT_STATUSES = ["ACTIVE", "UNDER_OFFER", "SOLD", "RENTED"] as const;

const tag = z
  .string()
  .trim()
  .max(60)
  .regex(/^[A-Za-z_][A-Za-z0-9_.-]*$/, "Use letters, numbers, dots, dashes and underscores, and start with a letter.");

export const layoutInput = z.object({
  format: z.enum(OUT_FORMATS),
  root: tag.default("listings"),
  item: tag.default("listing"),
  /** `always` writes a fixed value, for what a portal wants and the CRM does not have, such as an office number. */
  fields: z
    .array(z.object({ name: tag, from: z.enum(OUT_FIELDS).nullable(), always: z.string().max(200).default("") }))
    .max(80)
    .refine((fields) => new Set(fields.map((field) => field.name)).size === fields.length, "Two fields have the same name."),
  /** Our word to theirs: { status: { ACTIVE: "For sale" } }. */
  values: z.record(z.enum(["status", "purpose", "type"]), z.record(z.string().max(40), z.string().max(80))).optional(),
});
export type OutLayout = z.infer<typeof layoutInput>;

export const chosenInput = z.object({
  statuses: z.array(z.enum(OUT_STATUSES)).min(1, "Choose at least one status."),
  purposes: z.array(z.enum(["SALE", "RENT"])).min(1, "Choose sale, rental or both."),
  /** Empty: every home. */
  teamIds: z.array(z.string().max(40)).max(50),
  /** Also homes that came in from another system. Many sources do not allow passing them on. */
  sourced: z.boolean(),
});
export type Chosen = z.infer<typeof chosenInput>;

export const outgoingInput = z.object({
  name: z.string().trim().min(1, "Give the feed a name.").max(80),
  layout: layoutInput,
  chosen: chosenInput,
});

export const usualLayout = (format: OutFormat): OutLayout => ({
  ...{ format, root: "listings", item: "listing" },
  fields: OUT_FIELDS.map((from) => ({ name: from, from, always: "" })),
});
