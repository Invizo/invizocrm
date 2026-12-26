// Browser safe. What a column of another product's export can fill, and how known exports name their columns.
import { DEFINITIONS, type RecordDefinition } from "@/lib/records/definitions";

/** In the order they are written, so that everything a record points to is there before it. */
export const MOVE_KINDS = ["companies", "contacts", "leads", "properties", "deals", "notes"] as const;
export type MoveKind = (typeof MOVE_KINDS)[number];
export const isMoveKind = (value: string): value is MoveKind => (MOVE_KINDS as readonly string[]).includes(value);
export const PRODUCTS = ["espocrm", "hubspot", "table"] as const;
export type Product = (typeof PRODUCTS)[number];

/** Fields that only a move knows. The label is a key in messages/en/moves. */
const PERSON = [
  "oldId",
  "firstName",
  "lastName",
  "agent",
  "optOutEmail",
  "optOutCalls",
  "agreed",
  "agreedWording",
  "agreedOn",
  "keep",
] as const;
export const EXTRA: Record<MoveKind, readonly string[]> = {
  companies: ["oldId", "agent", "keep"],
  contacts: [...PERSON, "company"],
  leads: PERSON,
  properties: ["oldId", "agent", "owner", "keep"],
  deals: ["oldId", "agent", "stage", "contact", "property", "keep"],
  notes: ["text", "writtenOn", "author", "about", "aboutCompany", "aboutContact", "aboutLead", "aboutProperty", "aboutDeal"],
};
/** Several columns may fill these; every other field takes one. */
export const MANY: ReadonlySet<string> = new Set(["keep", "owner", "contact", "company", "about"]);

export const definitionOfKind = (kind: MoveKind): RecordDefinition | null => (kind === "notes" ? null : DEFINITIONS[kind]);

/** What points to other records, and to which kind of them. Null: any kind. */
export const LINKS: Record<string, MoveKind | null> = {
  company: "companies",
  owner: "contacts",
  contact: "contacts",
  property: "properties",
  about: null,
  aboutCompany: "companies",
  aboutContact: "contacts",
  aboutLead: "leads",
  aboutProperty: "properties",
  aboutDeal: "deals",
};

export const recordFields = (kind: MoveKind): string[] =>
  (definitionOfKind(kind)?.fields ?? [])
    .filter((field) => !field.readOnly || field.name === "lostReason")
    .filter((field) => !field.target && field.kind !== "stage" && field.name !== "createdAt")
    .filter((field) => !(kind === "leads" && field.name === "status"))
    .map((field) => field.name);
export const fieldsOf = (kind: MoveKind): string[] => [...recordFields(kind), ...EXTRA[kind]];

export const plainHeading = (text: string) => text.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, "");

type Layout = {
  /** Any one of these groups of columns, complete, gives the export away. */
  signs: Partial<Record<MoveKind, string[][]>>;
  columns: Partial<Record<MoveKind, Record<string, string>>>;
};
const person = { firstname: "firstName", lastname: "lastName", name: "name" };

/**
 * Written from the public descriptions of the exports. A column that is not here is shown as not recognised, and
 * nothing is guessed for it.
 */
export const LAYOUTS: Record<Exclude<Product, "table">, Layout> = {
  hubspot: {
    signs: {
      contacts: [["recordid", "firstname", "lastname"], ["recordidcontact"]],
      companies: [["recordid", "companyname"], ["recordidcompany"]],
      deals: [["recordid", "dealname"], ["recordiddeal"]],
      notes: [["notebody"]],
    },
    columns: {
      contacts: {
        ...person,
        recordid: "oldId",
        recordidcontact: "oldId",
        email: "emails",
        phonenumber: "phones",
        streetaddress: "address",
        contactowner: "agent",
        associatedcompanyids: "company",
        primaryassociatedcompanyid: "company",
        unsubscribedfromallemail: "optOutEmail",
      },
      companies: {
        recordid: "oldId",
        recordidcompany: "oldId",
        companyname: "name",
        phonenumber: "phones",
        websiteurl: "website",
        streetaddress: "address",
        companyowner: "agent",
      },
      deals: {
        recordid: "oldId",
        recordiddeal: "oldId",
        dealname: "name",
        dealstage: "stage",
        amount: "value",
        closedate: "closeOn",
        dealowner: "agent",
        associatedcontactids: "contact",
        closedlostreason: "lostReason",
        dealcurrencycode: "currency",
        currency: "currency",
      },
      notes: {
        notebody: "text",
        activitydate: "writtenOn",
        activityassignedto: "author",
        associatedcontactids: "aboutContact",
        associatedcompanyids: "aboutCompany",
        associateddealids: "aboutDeal",
      },
    },
  },
  espocrm: {
    signs: {
      contacts: [
        ["id", "emailaddress", "accountid", "lastname"],
        ["id", "accountid", "firstname"],
      ],
      leads: [
        ["id", "status", "lastname", "source"],
        ["id", "status", "firstname", "emailaddress"],
      ],
      companies: [
        ["id", "name", "website", "billingaddresscity"],
        ["id", "name", "industry"],
      ],
      deals: [
        ["id", "stage", "amount"],
        ["id", "stage", "closedate"],
      ],
      notes: [["post", "parentid"]],
    },
    columns: {
      contacts: {
        ...person,
        id: "oldId",
        emailaddress: "emails",
        phonenumber: "phones",
        accountid: "company",
        addressstreet: "address",
        assigneduser: "agent",
        assignedusername: "agent",
        emailaddressisoptedout: "optOutEmail",
        phonenumberisoptedout: "optOutCalls",
        donotcall: "optOutCalls",
        description: "keep",
      },
      leads: {
        ...person,
        id: "oldId",
        emailaddress: "email",
        phonenumber: "phone",
        source: "source",
        assigneduser: "agent",
        assignedusername: "agent",
        emailaddressisoptedout: "optOutEmail",
        phonenumberisoptedout: "optOutCalls",
        donotcall: "optOutCalls",
        description: "message",
      },
      companies: {
        id: "oldId",
        name: "name",
        website: "website",
        emailaddress: "emails",
        phonenumber: "phones",
        billingaddressstreet: "address",
        assigneduser: "agent",
        assignedusername: "agent",
        description: "keep",
      },
      deals: {
        id: "oldId",
        name: "name",
        stage: "stage",
        amount: "value",
        amountcurrency: "currency",
        closedate: "closeOn",
        contactid: "contact",
        contactsids: "contact",
        assigneduser: "agent",
        assignedusername: "agent",
        leadsource: "source",
        description: "keep",
      },
      notes: { post: "text", createdat: "writtenOn", createdbyname: "author", parentid: "about" },
    },
  },
};

/** Which product and kind of record a file holds, from its headings. Null: none of the known exports. */
export function recognise(headers: string[]): { product: Exclude<Product, "table">; kind: MoveKind } | null {
  const there = new Set(headers.map(plainHeading));
  for (const product of ["hubspot", "espocrm"] as const)
    for (const kind of ["deals", "notes", "leads", "contacts", "companies"] as const)
      if (LAYOUTS[product].signs[kind]?.some((group) => group.every((heading) => there.has(heading)))) return { product, kind };
  return null;
}

/** The fields of a known export. A field that takes one column gets the first one that has it. */
export function knownMatching(product: Exclude<Product, "table">, kind: MoveKind, headers: string[]): (string | null)[] {
  const columns = LAYOUTS[product].columns[kind] ?? {};
  return firstOnly(headers.map((heading) => columns[plainHeading(heading)] ?? null));
}

export function firstOnly(matching: (string | null)[]): (string | null)[] {
  const taken = new Set<string>();
  return matching.map((field) => {
    if (!field || (taken.has(field) && !MANY.has(field))) return null;
    taken.add(field);
    return field;
  });
}

/** Headings of plain tables for what only a move knows. */
export const ALSO_CALLED: Record<string, string[]> = {
  oldId: ["id", "recordid", "oldid", "number", "reference"],
  firstName: ["firstname", "givenname"],
  lastName: ["lastname", "surname", "familyname"],
  agent: ["agent", "assignedto", "assignedagent"],
  optOutEmail: ["unsubscribed", "emailoptout", "optout", "noemail"],
  optOutCalls: ["donotcall", "nocalls", "calloptout"],
  agreed: ["subscribed", "consent", "optin", "newsletter"],
  agreedWording: ["consentwording", "consenttext"],
  agreedOn: ["consentdate", "consentedon", "optindate"],
  company: ["companyid"],
  owner: ["ownerid", "ownerids", "vendorid", "sellerid"],
  contact: ["contactid", "contactids", "clientid", "buyerid"],
  property: ["propertyid", "listingid"],
  stage: ["stage", "status", "dealstage"],
  text: ["text", "note", "body", "comment"],
  writtenOn: ["date", "createdat", "writtenon"],
  author: ["author", "writtenby", "createdby"],
  about: ["recordid", "about", "parentid"],
  aboutCompany: ["companyid"],
  aboutContact: ["contactid"],
  aboutLead: ["leadid"],
  aboutProperty: ["propertyid"],
  aboutDeal: ["dealid"],
};
