import { z } from "zod";

/** The fields a source can fill. The names are those of the property, and `name` is the street. */
export const FEED_FIELDS = [
  ...(["status", "purpose", "type", "name", "price", "currency", "area", "city", "postalCode"] as const),
  ...(["bedrooms", "bathrooms", "interiorSize", "lotSize", "floor", "yearBuilt", "energyRating"] as const),
  ...(["features", "description", "listingNumber", "hideAddress", "latitude", "longitude"] as const),
] as const;
export type FeedField = (typeof FEED_FIELDS)[number];
/** What else a file can say about a home. */
export const EXTRA_FIELDS = ["photos", "office", "updatedAt"] as const;
export type MapField = FeedField | (typeof EXTRA_FIELDS)[number];

export const FORMATS = ["reso", "blm", "openimmo", "reaxml", "kyero", "custom"] as const;
export type Format = (typeof FORMATS)[number];
export const KINDS = ["reso", "url", "sftp", "upload"] as const;
export type SourceKind = (typeof KINDS)[number];

/** Fields whose words must be ones we know. A word nobody matched holds the home back. */
export const CHOICE_FIELDS = ["status", "purpose", "type"] as const;
export type ChoiceField = (typeof CHOICE_FIELDS)[number];

const path = z.string().trim().max(300);
export const mappingInput = z.object({
  /** Where the homes are in a file of an own layout, and what tells them apart. */
  list: path.optional(),
  id: path.optional(),
  fields: z.partialRecord(z.enum([...FEED_FIELDS, ...EXTRA_FIELDS]), path).default({}),
  /** What a word of the source means here. */
  values: z.partialRecord(z.enum(CHOICE_FIELDS), z.record(z.string().max(200), z.string().max(40))).default({}),
  /** For what the file never says, such as "everything in it is for sale". */
  always: z.partialRecord(z.enum(CHOICE_FIELDS), z.string().max(40)).default({}),
  currency: z
    .string()
    .regex(/^[A-Z]{3}$/)
    .optional(),
  /** The unit of sizes in a file of an own layout. */
  sizeUnit: z.enum(["sqm", "sqft"]).optional(),
});
export type Mapping = z.infer<typeof mappingInput>;

export const rulesInput = z.object({
  /** Shown under the home on public pages, for example "Listing data by ...". */
  attribution: z.string().trim().max(300).default(""),
  showOffice: z.boolean().default(false),
  mostPhotos: z.number().int().min(1).max(60).nullable().default(null),
  /** Homes leave the public pages when the source could not be read for this long. */
  refreshHours: z.number().int().min(1).max(720).nullable().default(null),
  /** The file holds only what changed, so a home that is not in it stays as it is. */
  onlyChanges: z.boolean().default(false),
});
export type SourceRules = z.infer<typeof rulesInput>;

export const mappingOf = (stored: unknown): Mapping => mappingInput.catch({ fields: {}, values: {}, always: {} }).parse(stored);
export const rulesOf = (stored: unknown): SourceRules => {
  const parsed = rulesInput.safeParse(stored ?? {});
  return parsed.success ? parsed.data : rulesInput.parse({});
};

/** `code` has a text `problem_<code>` in messages/en/listings. */
export type Problem = { field: string; code: string; value?: string };
export type PhotoRef = { url?: string; name?: string; description?: string; floorPlan?: boolean; version?: string };
export type Home = {
  id: string;
  /** The source itself says that the home is no longer offered. */
  gone: boolean;
  values: Partial<Record<FeedField, unknown>>;
  photos: PhotoRef[];
  office: string | null;
  updatedAt: string | null;
  /** The home waits while one of these is there. */
  problems: Problem[];
};
export type Raw = Record<string, unknown>;

/** Why a run stopped with nothing changed. `code` has a text `failed_<code>` in messages/en/listings. */
export class FeedError extends Error {
  constructor(
    readonly code:
      | ("unreachable" | "access" | "not_found" | "too_large" | "incomplete" | "unknown_format" | "empty" | "many_gone")
      | ("host_changed" | "no_list" | "no_file" | "address" | "failed"),
    readonly detail = "",
  ) {
    super(detail ? `${code}: ${detail}` : code);
    this.name = "FeedError";
  }
}

// ------------------------------------------------------------------------------------------------ Reading a tree

const textOf = (value: unknown): string => {
  if (value === null || value === undefined) return "";
  if (typeof value === "object") return "#text" in value ? textOf((value as Raw)["#text"]) : "";
  return String(value).trim();
};

/** Everything at a path such as `images.image.url` or `address.@display`. Lists are walked through. */
export function nodesAt(tree: unknown, at: string): unknown[] {
  let here: unknown[] = [tree];
  for (const step of at.split(".").filter(Boolean))
    here = here.flatMap((node) =>
      [node].flat().flatMap((one) => {
        if (!one || typeof one !== "object") return [];
        const found = Object.hasOwn(one, step) ? (one as Raw)[step] : undefined;
        return found === undefined || found === null ? [] : [found].flat();
      }),
    );
  return here;
}
export const allAt = (tree: unknown, at: string): string[] => nodesAt(tree, at).map(textOf).filter(Boolean);
/** The first text one of the paths leads to. */
export function textAt(tree: unknown, ...paths: string[]): string {
  for (const at of paths) {
    const found = allAt(tree, at)[0];
    if (found) return found;
  }
  return "";
}

// ------------------------------------------------------------------------------------------------ Values

/** "1.250,50", "1,250.50" and "350 000 EUR" as a number. */
export function numberIn(text: string): number | null {
  let plain = text.replace(/[^\d.,\-]/g, "");
  if (!/\d/.test(plain)) return null;
  const comma = plain.lastIndexOf(",");
  const dot = plain.lastIndexOf(".");
  const mark = comma > dot ? "," : ".";
  const last = Math.max(comma, dot);
  // One mark followed by exactly three digits separates thousands: nobody writes a price with three decimals.
  const decimals = last >= 0 && plain.length - last - 1 !== 3 && plain.split(mark).length === 2;
  plain = decimals ? `${plain.slice(0, last).replace(/[.,]/g, "")}.${plain.slice(last + 1)}` : plain.replace(/[.,]/g, "");
  const value = Number(plain);
  return Number.isFinite(value) ? value : null;
}
/** A number of a format that always writes a dot before decimals. */
export function plainNumber(text: string): number | null {
  const value = Number(text.replace(/[,\s]/g, ""));
  return text.trim() && Number.isFinite(value) ? value : null;
}

const SQM: Record<string, number> = { sqm: 1, sqft: 0.09290304, acre: 4046.8564224, hectare: 10_000, square: 9.290304 };
export function sizeIn(value: number | null, from: string, to: string): number | null {
  const [known, wanted] = [SQM[from], SQM[to === "sqft" ? "sqft" : "sqm"]];
  return value && value > 0 && known ? Math.round((value * known) / wanted) : null;
}

export type RentPeriod = "week" | "month" | "quarter" | "year" | "day";
/** Rents are kept per month. */
export function perMonth(value: number | null, period: RentPeriod): number | null {
  if (value === null) return null;
  const factor = { day: 365 / 12, week: 52 / 12, month: 1, quarter: 1 / 3, year: 1 / 12 }[period];
  return Math.round(value * factor * 100) / 100;
}

const ENTITIES: Record<string, string> = { amp: "&", lt: "<", gt: ">", quot: '"', apos: "'", nbsp: " " };
/** A description without markup. Only the text is kept, so nothing of the source runs on our pages. */
export function plainText(html: string): string {
  return html
    .replace(/<(script|style)\b[\s\S]*?<\/\1>/gi, "")
    .replace(/<\s*(br|\/p|\/li|\/div|\/h\d)\b[^>]*>/gi, "\n")
    .replace(/<\/?[a-z][^>]*>/gi, "")
    .replace(/&(#\d{1,7}|#x[\da-f]{1,6}|[a-z]+);/gi, (whole, name: string) => {
      if (name[0] !== "#") return ENTITIES[name.toLowerCase()] ?? whole;
      const code = /^#x/i.test(name) ? parseInt(name.slice(2), 16) : Number(name.slice(1));
      return code > 31 && code < 0x110000 ? String.fromCodePoint(code) : " ";
    })
    .replace(/[ \t\r]+/g, " ")
    .replace(/ ?\n ?/g, "\n")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
}

export const yes = (text: string) => /^(1|true|yes|y|ja|si)$/i.test(text.trim());
export const no = (text: string) => /^(0|false|no|n|nein)$/i.test(text.trim());
