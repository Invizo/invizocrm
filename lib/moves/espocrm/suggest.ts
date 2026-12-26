// Browser safe. Which field of an EspoCRM record fills which field here, before anybody chose something.
import { DEFINITIONS, type RecordDefinition } from "@/lib/records/definitions";
import { plainHeading } from "@/lib/moves/fields";
import { KIND_OF, type MappedType, type OldField } from "@/lib/moves/espocrm/types";

export const definitionOf = (type: MappedType): RecordDefinition => DEFINITIONS[KIND_OF[type]];

/** Read by the code itself, because they belong together or point to other records. Not offered for choosing. */
const FIXED = new Set(
  [
    ...["name", "firstName", "lastName", "middleName", "salutationName", "emailAddress", "phoneNumber", "doNotCall"],
    ...["emailAddressIsOptedOut", "emailAddressIsInvalid", "phoneNumberIsOptedOut", "phoneNumberIsInvalid"],
    ...["createdAt", "modifiedAt", "createdBy", "modifiedBy", "assignedUser", "assignedUsers", "collaborators", "teams"],
    ...["streamUpdatedAt", "versionNumber", "deleted", "isFollowed", "followers", "originalLead", "convertedAt"],
    ...["amount", "closeDate", "amountWeightedConverted", "amountConverted", "acceptanceStatus", "targetListIsOptedOut"],
  ].map(plainHeading),
);
/** Kinds of field that hold no value of their own, or belong to the program. */
const NO_VALUE = new Set([
  ...["link", "linkMultiple", "linkParent", "linkOne", "file", "image", "attachmentMultiple", "foreign", "map", "note"],
  ...["currencyConverted", "password", "autoincrement", "jsonObject", "personName", "email", "phone", "address"],
]);

export const mayChoose = (type: MappedType, name: string, kind: string): boolean =>
  !FIXED.has(plainHeading(name)) &&
  !NO_VALUE.has(kind) &&
  !(type === "Lead" && name === "status") &&
  !(type === "Opportunity" && name === "stage");

/** What a choice may name besides the fields of the record. */
export const CONSENT_FIELDS = ["agreed", "agreedWording", "agreedOn"] as const;

/** The fields here that a choice may fill. */
export function targetsOf(type: MappedType): string[] {
  const taken = ["name", "emails", "phones", "email", "phone", "currency", "contactId", "tags", "closeOn", "createdAt"];
  const own = definitionOf(type)
    .fields.filter((field) => !field.target && (!field.readOnly || field.name === "lostReason") && !taken.includes(field.name))
    .filter((field) => !(type === "Opportunity" && field.name === "value"))
    .filter((field) => !((type === "Lead" || type === "Target") && field.name === "status"))
    .map((field) => field.name);
  return [...own, ...(["contacts", "leads"].includes(KIND_OF[type]) ? CONSENT_FIELDS : [])];
}

const WORDS: Record<string, string[]> = {
  bedrooms: ["bedroomcount", "bedroomscount", "beds", "numberofbedrooms"],
  bathrooms: ["bathroomcount", "bathroomscount", "baths", "numberofbathrooms"],
  interiorSize: ["square", "squarearea", "livingarea", "interiorarea", "size", "totalarea"],
  lotSize: ["landarea", "plotarea", "lotarea", "plotsize", "landsize"],
  yearBuilt: ["yearofconstruction", "constructionyear", "buildyear"],
  floor: ["floornumber"],
  purpose: ["requesttype", "dealtype", "offertype", "saleorrent"],
  type: ["propertytype"],
  types: ["propertytype", "type", "propertytypes"],
  listingNumber: ["number", "mlsnumber", "reference", "listingid"],
  priceMin: ["fromprice", "budgetmin", "minprice"],
  priceMax: ["toprice", "budgetmax", "maxprice", "budget", "price"],
  sizeMin: ["fromsquare", "minsquare", "minsize"],
  sizeMax: ["tosquare", "maxsquare", "maxsize"],
  bedroomsMin: ["frombedroomcount", "bedroomcount", "minbedrooms"],
  bathroomsMin: ["frombathroomcount", "bathroomcount", "minbathrooms"],
  budget: ["opportunityamount"],
  website: ["websiteurl"],
  source: ["leadsource"],
  message: ["description"],
  description: ["description"],
  notes: ["description"],
  lostReason: ["reasonlost", "lossreason"],
};

export function suggest(type: MappedType, field: Omit<OldField, "suggested">, free: Set<string>): string {
  const heading = plainHeading(field.name);
  // The kind of a company means something else there: customer or partner.
  const found =
    type === "Account" && heading === "type"
      ? undefined
      : [...free].find((name) => plainHeading(name) === heading || WORDS[name]?.includes(heading));
  if (found) free.delete(found);
  return found ?? "keep";
}
