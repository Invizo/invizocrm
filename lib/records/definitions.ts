// Browser safe. One definition per kind of record: lists, forms, search, export and history all read it.
import type { RecordType } from "@/lib/access/permissions";

export type FieldKind =
  | "text"
  | "longtext"
  | "email"
  | "phone"
  | "emails"
  | "phones"
  | "money"
  | "currency"
  | "number"
  | "decimal"
  | "flag"
  | "select"
  | "multi"
  | "words"
  | "link"
  | "links"
  | "day"
  | "date"
  /** A stage of a pipeline. Set by moving the deal, never typed. */
  | "stage";

export type FieldDef = {
  name: string;
  kind: FieldKind;
  /** Key in messages/en/records. */
  label: string;
  /** Choices of select and multi fields. Each has a message key `${name}_${value}`. */
  options?: readonly string[];
  required?: boolean;
  /** Shown in the list until the person chooses their own columns. */
  column?: boolean;
  /** Found by the list's search box and quick search. */
  search?: boolean;
  sort?: boolean;
  filter?: boolean;
  /** Can be narrowed between a lowest and a highest value. */
  range?: boolean;
  /** Kind of record a link or links field points to. */
  target?: "companies" | "contacts" | "properties";
  /** Set by the app, not typed in. */
  readOnly?: boolean;
  /** Chosen in the form until the person picks something else. */
  initial?: string;
  /** Left out when adding, the table fills it in. */
  hasDefault?: boolean;
  /** Changed on an existing record only, so neither asked when adding nor imported. */
  later?: boolean;
  /** Does not apply when another field has one of these values: land has no bedrooms. */
  notFor?: { field: string; values: readonly string[] };
  /** Largest number, and the smallest when it is below zero. */
  limit?: number;
  /** Written with the workspace's unit for sizes. */
  size?: boolean;
};

export type RecordDefinition = {
  type: RecordType;
  /** Address of the list and of the API. */
  slug: "leads" | "contacts" | "companies" | "properties" | "requests" | "deals";
  model: "lead" | "contact" | "company" | "property" | "request" | "deal";
  fields: readonly FieldDef[];
  /** Field shown under the name in quick search. */
  detail: string;
  noImport?: boolean;
};

export const LEAD_STATUSES = ["NEW", "CONTACTED", "QUALIFIED", "CONVERTED", "LOST", "SPAM"] as const;
export const LEAD_WANTS = ["BUY", "RENT", "SELL", "LET", "VALUATION"] as const;
export const CONTACT_TYPES = ["buyer", "seller", "landlord", "tenant", "investor", "partner"] as const;
export const COMPANY_KINDS = ["agency", "developer", "lender", "law_firm", "other"] as const;

export const PROPERTY_STATUSES = ["DRAFT", "ACTIVE", "UNDER_OFFER", "SOLD", "RENTED", "WITHDRAWN", "ARCHIVED"] as const;
export const PURPOSES = ["SALE", "RENT"] as const;
export const PROPERTY_TYPES = [
  "house",
  "apartment",
  "townhouse",
  "villa",
  "land",
  "office",
  "retail",
  "industrial",
  "other",
] as const;
export const REQUEST_STATUSES = ["OPEN", "PAUSED", "CLOSED"] as const;
export const FINANCING = ["cash", "approved", "in_progress", "needed"] as const;

const name: FieldDef = { name: "name", kind: "text", label: "name", required: true, column: true, search: true, sort: true };
const tags: FieldDef = { name: "tags", kind: "words", label: "tags", filter: true };
const created: FieldDef = { name: "createdAt", kind: "date", label: "createdAt", column: true, sort: true, readOnly: true };

export const DEFINITIONS: Record<RecordDefinition["slug"], RecordDefinition> = {
  leads: {
    type: "lead",
    slug: "leads",
    model: "lead",
    detail: "phone",
    fields: [
      name,
      {
        name: "status",
        kind: "select",
        label: "status",
        options: LEAD_STATUSES,
        initial: "NEW",
        hasDefault: true,
        required: true,
        column: true,
        sort: true,
        filter: true,
      },
      { name: "phone", kind: "phone", label: "phone", column: true, search: true },
      { name: "email", kind: "email", label: "email", column: true, search: true, sort: true },
      { name: "wants", kind: "select", label: "wants", options: LEAD_WANTS, column: true, sort: true, filter: true },
      { name: "budget", kind: "money", label: "budget", column: true, sort: true },
      { name: "areas", kind: "words", label: "areas", filter: true },
      { name: "timeline", kind: "text", label: "timeline" },
      { name: "source", kind: "text", label: "source", filter: true, sort: true },
      { name: "message", kind: "longtext", label: "message", search: true },
      { name: "propertyId", kind: "link", label: "propertyId", target: "properties", readOnly: true },
      tags,
      created,
    ],
  },
  contacts: {
    type: "contact",
    slug: "contacts",
    model: "contact",
    detail: "phones",
    fields: [
      name,
      { name: "phones", kind: "phones", label: "phones", column: true, search: true },
      { name: "emails", kind: "emails", label: "emails", column: true, search: true },
      { name: "types", kind: "multi", label: "types", options: CONTACT_TYPES, column: true, filter: true },
      { name: "address", kind: "text", label: "address", search: true },
      { name: "companyIds", kind: "links", label: "companyIds", target: "companies" },
      tags,
      created,
    ],
  },
  companies: {
    type: "company",
    slug: "companies",
    model: "company",
    detail: "kind",
    fields: [
      name,
      {
        name: "kind",
        kind: "select",
        label: "kind",
        options: COMPANY_KINDS,
        hasDefault: true,
        required: true,
        column: true,
        filter: true,
        sort: true,
      },
      { name: "phones", kind: "phones", label: "phones", column: true, search: true },
      { name: "emails", kind: "emails", label: "emails", column: true, search: true },
      { name: "website", kind: "text", label: "website" },
      { name: "address", kind: "text", label: "address", search: true },
      tags,
      created,
    ],
  },
  properties: {
    type: "property",
    slug: "properties",
    model: "property",
    detail: "area",
    fields: [
      { ...name, label: "street" },
      {
        name: "status",
        kind: "select",
        label: "status",
        options: PROPERTY_STATUSES,
        initial: "DRAFT",
        hasDefault: true,
        later: true,
        required: true,
        column: true,
        sort: true,
        filter: true,
      },
      {
        name: "purpose",
        kind: "select",
        label: "purpose",
        options: PURPOSES,
        initial: "SALE",
        hasDefault: true,
        required: true,
        filter: true,
        sort: true,
      },
      { name: "type", kind: "select", label: "type", options: PROPERTY_TYPES, column: true, filter: true, sort: true },
      { name: "price", kind: "money", label: "price", column: true, sort: true, range: true },
      { name: "currency", kind: "currency", label: "currency", hasDefault: true, required: true },
      { name: "area", kind: "text", label: "area", column: true, search: true, sort: true, filter: true },
      { name: "city", kind: "text", label: "city", search: true, filter: true },
      { name: "postalCode", kind: "text", label: "postalCode", search: true },
      {
        name: "bedrooms",
        kind: "number",
        label: "bedrooms",
        column: true,
        sort: true,
        range: true,
        limit: 200,
        notFor: { field: "type", values: ["land", "office", "retail", "industrial"] },
      },
      {
        name: "bathrooms",
        kind: "number",
        label: "bathrooms",
        range: true,
        limit: 200,
        notFor: { field: "type", values: ["land"] },
      },
      {
        name: "interiorSize",
        kind: "number",
        label: "interiorSize",
        size: true,
        column: true,
        sort: true,
        range: true,
        notFor: { field: "type", values: ["land"] },
      },
      {
        name: "lotSize",
        kind: "number",
        label: "lotSize",
        size: true,
        range: true,
        notFor: { field: "type", values: ["apartment"] },
      },
      {
        name: "floor",
        kind: "number",
        label: "floor",
        limit: 200,
        notFor: { field: "type", values: ["land", "house", "villa", "townhouse"] },
      },
      { name: "yearBuilt", kind: "number", label: "yearBuilt", limit: 2200, notFor: { field: "type", values: ["land"] } },
      { name: "energyRating", kind: "text", label: "energyRating", notFor: { field: "type", values: ["land"] } },
      { name: "features", kind: "words", label: "features", filter: true },
      { name: "description", kind: "longtext", label: "description", search: true },
      { name: "listingNumber", kind: "text", label: "listingNumber", search: true },
      {
        name: "closedOn",
        kind: "day",
        label: "soldOn",
        later: true,
        notFor: { field: "status", values: ["DRAFT", "ACTIVE", "UNDER_OFFER", "WITHDRAWN"] },
      },
      { name: "ownerIds", kind: "links", label: "ownerIds", target: "contacts" },
      { name: "hideAddress", kind: "flag", label: "hideAddress" },
      { name: "latitude", kind: "decimal", label: "latitude", limit: 90, range: true },
      { name: "longitude", kind: "decimal", label: "longitude", limit: 180, range: true },
      tags,
      created,
    ],
  },
  requests: {
    type: "request",
    slug: "requests",
    model: "request",
    detail: "notes",
    noImport: true,
    fields: [
      // Left empty, it is written from what the person looks for.
      { ...name, label: "requestName", required: false },
      { name: "contactId", kind: "link", label: "contactId", target: "contacts", required: true, column: true },
      {
        name: "status",
        kind: "select",
        label: "status",
        options: REQUEST_STATUSES,
        initial: "OPEN",
        hasDefault: true,
        required: true,
        column: true,
        sort: true,
        filter: true,
      },
      {
        name: "purpose",
        kind: "select",
        label: "purpose",
        options: PURPOSES,
        initial: "SALE",
        hasDefault: true,
        required: true,
        filter: true,
      },
      { name: "types", kind: "multi", label: "types", options: PROPERTY_TYPES, filter: true },
      { name: "areas", kind: "words", label: "areas", column: true, filter: true },
      { name: "priceMin", kind: "money", label: "priceMin" },
      { name: "priceMax", kind: "money", label: "priceMax", column: true, sort: true },
      { name: "bedroomsMin", kind: "number", label: "bedroomsMin", limit: 200, column: true },
      { name: "bathroomsMin", kind: "number", label: "bathroomsMin", limit: 200 },
      { name: "sizeMin", kind: "number", label: "sizeMin", size: true },
      { name: "sizeMax", kind: "number", label: "sizeMax", size: true },
      { name: "mustHave", kind: "words", label: "mustHave" },
      { name: "moveDate", kind: "day", label: "moveDate", sort: true },
      { name: "financing", kind: "select", label: "financing", options: FINANCING, filter: true },
      { name: "notes", kind: "longtext", label: "notes" },
      tags,
      created,
    ],
  },
  deals: {
    type: "deal",
    slug: "deals",
    model: "deal",
    detail: "source",
    noImport: true,
    fields: [
      // Left empty, it is the address of the property or the name of the first contact.
      { ...name, label: "dealName", required: false },
      { name: "stageId", kind: "stage", label: "stage", readOnly: true, column: true, filter: true },
      { name: "propertyId", kind: "link", label: "propertyId", target: "properties", column: true },
      { name: "value", kind: "money", label: "value", column: true, sort: true, range: true },
      { name: "currency", kind: "currency", label: "currency", hasDefault: true, required: true },
      { name: "closeOn", kind: "day", label: "closeOn", column: true, sort: true },
      { name: "source", kind: "text", label: "source", filter: true, sort: true },
      { name: "finalPrice", kind: "money", label: "finalPrice", readOnly: true, sort: true },
      { name: "closedOn", kind: "day", label: "closedOn", readOnly: true, sort: true },
      { name: "lostReason", kind: "text", label: "lostReason", readOnly: true, filter: true },
      tags,
      created,
    ],
  },
};

export const SLUGS = Object.keys(DEFINITIONS) as RecordDefinition["slug"][];
export const definitionOf = (slug: string): RecordDefinition | undefined =>
  Object.hasOwn(DEFINITIONS, slug) ? DEFINITIONS[slug as RecordDefinition["slug"]] : undefined;
export const definitionFor = (type: string): RecordDefinition | undefined =>
  Object.values(DEFINITIONS).find((definition) => definition.type === type);

/** Whether a field makes sense for a record with these values. */
export const applies = (field: FieldDef, values: Record<string, unknown>): boolean =>
  !field.notFor?.values.includes(String(values[field.notFor.field] ?? ""));
