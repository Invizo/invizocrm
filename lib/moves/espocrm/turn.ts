import { createHash } from "node:crypto";
import type { StageRow } from "@/lib/deals/pipelines";
import { definitionOf } from "@/lib/moves/espocrm/suggest";
import { isMapped, KIND_OF, type FoundType, type Mapping, type OldType } from "@/lib/moves/espocrm/types";
import type { OldRecord } from "@/lib/moves/espocrm/client";
import { checkValue, toInternational } from "@/lib/records/values";

/** One old record in the form of this CRM. Nothing here reads or writes the database. */
export type Target = { type: string; id: string };
export type Where = {
  country: string;
  currency: string;
  timeZone: string;
  mapping: Required<Mapping>;
  fields: Partial<Record<OldType, FoundType["fields"]>>;
  stages: StageRow[];
  now: Date;
  /** Finds what an old record became. Null: it did not come over, or is gone. */
  find: (type: string, id: string) => Promise<Target | null>;
};
export type Turned = {
  /** Kind of record here. */
  type: string;
  name: string;
  values: Record<string, unknown>;
  /** What has no field here. Becomes a note on the record. */
  kept: string | null;
  /** Fields here whose field there is empty now. */
  cleared: string[];
  problems: string[];
  /** People and homes: how to recognise somebody who is here already. */
  emails: string[];
  phones: string[];
  contactIds: string[];
  agreed: { wording: string; on: Date } | null;
};

const list = (value: unknown): string[] => (Array.isArray(value) ? value.filter((entry) => typeof entry === "string") : []);
export const words = (value: unknown): string =>
  typeof value === "string" ? value.trim() : typeof value === "number" ? String(value) : "";
const plainText = (value: string) =>
  value
    .replace(/<br\s*\/?>|<\/p>/gi, "\n")
    .replace(/<[^>]+>/g, "")
    .replace(/&nbsp;/g, " ")
    .trim();
const low = (text: string) => text.trim().toLowerCase();
/** "2026-12-26 09:30:00" is UTC there. */
export const momentOf = (value: unknown): Date | null => {
  const found = /^(\d{4}-\d{2}-\d{2})(?:[ T](\d{2}:\d{2})(:\d{2})?)?/.exec(words(value));
  const at = found ? new Date(`${found[1]}T${found[2] ?? "00:00"}${found[3] ?? ":00"}Z`) : null;
  return at && Number.isFinite(+at) ? at : null;
};
export const digest = (id: string, value: unknown) =>
  createHash("sha256")
    .update(`${id} ${JSON.stringify(value ?? null)}`)
    .digest("base64url")
    .slice(0, 12);

/** "bedroomCount" becomes "Bedroom count". */
const labelOf = (name: string) => {
  const text = name
    .replace(/^c(?=[A-Z])/, "")
    .replace(/([a-z\d])([A-Z])/g, "$1 $2")
    .toLowerCase();
  return text.charAt(0).toUpperCase() + text.slice(1);
};
const said = (value: unknown): string =>
  Array.isArray(value)
    ? value.map(words).filter(Boolean).join(", ")
    : typeof value === "boolean"
      ? value
        ? "yes"
        : ""
      : plainText(words(value));
const says = (value: unknown) => value === true || ["yes", "true", "1"].includes(low(words(value)));
const address = (record: OldRecord, prefix: string) =>
  [
    record[`${prefix}Street`],
    [words(record[`${prefix}PostalCode`]), words(record[`${prefix}City`])].filter(Boolean).join(" "),
    record[`${prefix}State`],
    record[`${prefix}Country`],
  ]
    .map((part) => words(part).replace(/\s*\n\s*/g, ", "))
    .filter(Boolean)
    .join(", ")
    .slice(0, 200);

/** Every address with what the person said about it. */
export type Addresses = { emails: { value: string; no: boolean }[]; phones: { value: string; no: boolean }[]; bad: string[] };
export function addressesOf(record: OldRecord, country: string): Addresses {
  const rows = (field: string, name: string): Record<string, unknown>[] => {
    const all = record[`${field}Data`];
    if (Array.isArray(all) && all.length)
      return [...all].sort((a, b) => Number(b?.primary === true) - Number(a?.primary === true));
    return words(record[field]) ? [{ [name]: record[field], optOut: record[`${field}IsOptedOut`] }] : [];
  };
  const found: Addresses = { emails: [], phones: [], bad: [] };
  for (const row of rows("emailAddress", "emailAddress")) {
    const checked = checkValue({ name: "email", kind: "email", label: "email" }, row.emailAddress, country);
    if ("error" in checked) found.bad.push(words(row.emailAddress));
    else if (checked.value) found.emails.push({ value: String(checked.value), no: says(row.optOut) });
  }
  for (const row of rows("phoneNumber", "phoneNumber")) {
    const value = toInternational(words(row.phoneNumber), country);
    if (value) found.phones.push({ value, no: says(row.optOut) || says(record.doNotCall) });
    else if (words(row.phoneNumber)) found.bad.push(words(row.phoneNumber));
  }
  return found;
}

const lastChange = (record: OldRecord, where: Where) => momentOf(record.modifiedAt) ?? momentOf(record.createdAt) ?? where.now;

const agentsOf = (record: OldRecord, where: Where): string[] => {
  const old = [...new Set([words(record.assignedUserId), ...list(record.assignedUsersIds), ...list(record.usersIds)])];
  return [...new Set(old.map((id) => where.mapping.users[id]).filter(Boolean))];
};
/** Nobody named: the person who started it gets the record when it is created. */
const shared = (record: OldRecord, where: Where) => ({
  assignedToId: agentsOf(record, where)[0] ?? null,
  teamIds: [...new Set(list(record.teamsIds).map((id) => where.mapping.teams[id]))].filter(Boolean),
});

export async function turn(old: OldType, record: OldRecord, where: Where): Promise<Turned> {
  if (isMapped(old)) return turnRecord(old, record, where);
  if (old === "Meeting") return turnMeeting(record, where);
  if (old === "Call") return turnCall(record, where);
  return turnTask(old, record, where);
}

const empty = (type: string, name: string): Turned => ({
  ...{ type, name, values: {}, kept: null, cleared: [], problems: [], emails: [], phones: [], contactIds: [], agreed: null },
});

async function all(where: Where, type: string, ids: unknown[]): Promise<Target[]> {
  const found: Target[] = [];
  for (const id of new Set(ids.map(words).filter(Boolean))) {
    const target = await where.find(type, id);
    if (target && !found.some((entry) => entry.id === target.id)) found.push(target);
  }
  return found;
}

// ------------------------------------------------------------------------------------------------ Records with fields

async function turnRecord(old: keyof typeof KIND_OF, record: OldRecord, where: Where): Promise<Turned> {
  const definition = definitionOf(old);
  const fullName = [record.firstName, record.lastName].map(words).filter(Boolean).join(" ");
  const turned = empty(definition.type, (words(record.name) || fullName || words(record.accountName)).slice(0, 200));
  const { values, problems } = turned;
  const kept: string[] = [];
  const keep = (label: string, value: string) => value && kept.push(`${label}: ${value}`);

  const chosen = where.mapping.fields[old] ?? {};
  const agreed: Record<string, unknown> = {};
  for (const { name: field, suggested } of where.fields[old] ?? []) {
    const target = chosen[field] ?? suggested;
    const raw = record[field];
    const text = said(raw);
    if (target && !text) turned.cleared.push(target);
    if (!target || !text) continue;
    if (target === "keep") keep(labelOf(field), text);
    else if (["agreed", "agreedWording", "agreedOn"].includes(target)) agreed[target] = raw;
    else {
      const to = definition.fields.find((entry) => entry.name === target);
      if (!to || values[target] !== undefined) {
        keep(labelOf(field), text);
        continue;
      }
      const pick = (part: string) =>
        to.options?.find((option) => low(option) === low(part).replace(/[\s-]+/g, "_")) ??
        (target === "purpose"
          ? /rent|lease|let/i.test(part)
            ? "RENT"
            : /sale|sell|buy|purchase/i.test(part)
              ? "SALE"
              : part
          : part);
      const input =
        to.kind === "multi"
          ? (Array.isArray(raw) ? raw.map(words) : text.split(/[,;]/)).map((part) => pick(part.trim()))
          : to.kind === "words" && Array.isArray(raw)
            ? raw.map(words)
            : to.options
              ? pick(text)
              : to.kind === "number" && Number.isFinite(Number(text))
                ? String(Math.round(Number(text)))
                : to.kind === "money" && Number.isFinite(Number(text))
                  ? Number(text).toFixed(2)
                  : text;
      const checked = checkValue({ ...to, readOnly: false }, input, where.country);
      // What does not fit stays readable instead of being lost or holding up the whole record.
      if ("error" in checked) keep(labelOf(field), text);
      else values[target] = checked.value;
    }
  }

  if (!turned.name && old !== "RealEstateRequest") problems.push("The name is missing.");
  values.name = turned.name;
  Object.assign(values, shared(record, where));

  if (["company", "contact", "lead"].includes(definition.type)) {
    const { emails, phones, bad } = addressesOf(record, where.country);
    turned.emails = [...new Set(emails.map((entry) => entry.value))];
    turned.phones = [...new Set(phones.map((entry) => entry.value))];
    for (const value of bad) keep("Not a valid address or number", value);
    if (definition.type === "lead") {
      values.email = turned.emails[0] ?? null;
      values.phone = turned.phones[0] ?? null;
      for (const value of [...turned.emails.slice(1), ...turned.phones.slice(1)]) keep("Also reached at", value);
      if (!values.email && !values.phone) problems.push("There is no valid email address and no valid phone number.");
      keep("Address", address(record, "address"));
      keep("Company", words(record.accountName));
    } else {
      values.emails = turned.emails.slice(0, 30);
      values.phones = turned.phones.slice(0, 30);
      const place = address(record, old === "Account" ? "billingAddress" : "address");
      values.address ??= place || null;
      if (old === "Account") {
        const other = address(record, "shippingAddress");
        if (other !== place) keep("Shipping address", other);
      }
    }
    const wording = said(agreed.agreedWording);
    const on = momentOf(agreed.agreedOn);
    const yes = "agreed" in agreed ? says(agreed.agreed) : Boolean(wording && on);
    if (yes && wording && on && on <= where.now) turned.agreed = { wording: wording.slice(0, 2000), on };
  }

  if (definition.type === "contact")
    values.companyIds = (await all(where, "Account", [record.accountId, ...list(record.accountsIds)])).map((entry) => entry.id);
  if (old === "Target") values.tags = ["Target"];
  if (definition.type === "lead") {
    values.source ??= "import";
    if (old === "Lead") {
      const status = low(words(record.status));
      const contact = await where.find("Contact", words(record.createdContactId));
      values.status =
        status === "converted"
          ? "CONVERTED"
          : status === "in process"
            ? "CONTACTED"
            : ["recycled", "dead"].includes(status)
              ? "LOST"
              : "NEW";
      if (contact) values.contactId = contact.id;
      if (status === "converted") values.convertedAt = momentOf(record.convertedAt) ?? lastChange(record, where);
      if (status && !["new", "assigned", "in process", "converted", "recycled", "dead"].includes(status))
        keep("Status", words(record.status));
    }
  }
  if (definition.type === "property") {
    const street = words(record.addressStreet).replace(/\s*\n\s*/g, ", ");
    if (street && street !== turned.name) {
      keep("Name", turned.name);
      values.name = turned.name = street.slice(0, 200);
    }
    values.city ??= words(record.addressCity).slice(0, 200) || null;
    values.postalCode ??= words(record.addressPostalCode).slice(0, 200) || null;
    keep("State", words(record.addressState));
    values.currency = currencyOf(record.priceCurrency, where);
    const owners = [record.ownerId, ...list(record.ownersIds), record.contactId, ...list(record.contactsIds)];
    values.ownerIds = (await all(where, "Contact", owners)).map((entry) => entry.id);
  }
  if (definition.type === "request") {
    const [contact] = await all(where, "Contact", [record.contactId, ...list(record.contactsIds)]);
    if (contact) values.contactId = contact.id;
    else problems.push("The contact it belongs to did not come over.");
    if (!turned.name) values.name = turned.name = "Request";
    if (/closed|completed|cancel|lost/i.test(words(record.status))) values.status = "CLOSED";
  }
  if (definition.type === "deal") await turnDeal(record, where, turned, keep);
  turned.cleared = turned.cleared.filter(
    (name) => values[name] === undefined && definition.fields.some((entry) => entry.name === name),
  );
  turned.kept = kept.length ? kept.join("\n").slice(0, 10_000) : null;
  return turned;
}

const currencyOf = (value: unknown, where: Where) => (/^[A-Z]{3}$/.test(words(value)) ? words(value) : where.currency);

export const stageFor = (name: string, where: Pick<Where, "mapping" | "stages">): StageRow | null => {
  const chosen = where.mapping.stages[name];
  return where.stages.find((stage) => stage.id === chosen) ?? null;
};

async function turnDeal(record: OldRecord, where: Where, turned: Turned, keep: (label: string, value: string) => unknown) {
  const { values, problems } = turned;
  const stage = stageFor(words(record.stage), where);
  if (!stage)
    problems.push(words(record.stage) ? `Choose a stage for "${words(record.stage).slice(0, 80)}".` : "The stage is missing.");
  const amount = Number(record.amount);
  values.value =
    record.amount !== null && record.amount !== undefined && Number.isFinite(amount) && amount >= 0 ? amount.toFixed(2) : null;
  values.currency = currencyOf(record.amountCurrency, where);
  values.closeOn = momentOf(words(record.closeDate).slice(0, 10));
  values.source ??= "import";
  const home = (await all(where, "RealEstateProperty", [record.realEstatePropertyId, record.propertyId]))[0];
  values.propertyId = home?.id ?? null;
  if (stage) {
    values.stageId = stage.id;
    values.closedOn = stage.outcome === "OPEN" ? null : (values.closeOn ?? lastChange(record, where));
    values.finalPrice = stage.outcome === "WON" ? values.value : null;
    values.lostReason = stage.outcome === "LOST" ? (values.lostReason ?? "Not known from the earlier software") : null;
  }
  turned.contactIds = (await all(where, "Contact", [record.contactId, ...list(record.contactsIds)])).map((entry) => entry.id);
  // A deal has people here and no company of its own.
  keep("Company", words(record.accountName));
}

// ------------------------------------------------------------------------------------------------ Meetings, calls, tasks

const PARENTS = ["Contact", "Lead", "Target", "Opportunity", "RealEstateProperty", "RealEstateRequest", "Account"];
async function parentOf(record: OldRecord, where: Where): Promise<Target | null> {
  const type = words(record.parentType);
  return PARENTS.includes(type) ? where.find(type, words(record.parentId)) : null;
}

async function turnMeeting(record: OldRecord, where: Where): Promise<Turned> {
  const turned = empty("event", (words(record.name) || "Meeting").slice(0, 200));
  const start = momentOf(record.dateStart) ?? momentOf(record.dateStartDate);
  const end =
    momentOf(record.dateEnd) ?? (momentOf(record.dateEndDate) ? new Date(+momentOf(record.dateEndDate)! + 86_400_000) : null);
  if (!start || !end || end < start) turned.problems.push("The start or the end is missing.");
  const parent = await parentOf(record, where);
  const contacts = await all(where, "Contact", list(record.contactsIds));
  if (parent?.type === "contact" && !contacts.some((entry) => entry.id === parent.id)) contacts.push(parent);
  const [lead] = await all(where, "Lead", list(record.leadsIds));
  const status = low(words(record.status));
  const agents = agentsOf(record, where);
  turned.values = {
    ...{
      type: "MEETING",
      name: turned.name,
      startsAt: start,
      endsAt: end && start && +end === +start ? new Date(+start + 1_800_000) : end,
    },
    status: status === "held" ? "DONE" : ["not held", "canceled", "cancelled"].includes(status) ? "CANCELLED" : "PLANNED",
    ...{ timeZone: where.timeZone, notes: plainText(words(record.description)).slice(0, 5000) || null },
    agentIds: agents,
    teamIds: shared(record, where).teamIds,
    contactIds: contacts.map((entry) => entry.id),
    leadId: lead?.id ?? (parent?.type === "lead" ? parent.id : null),
    propertyId: parent?.type === "property" ? parent.id : null,
    dealId: parent?.type === "deal" ? parent.id : null,
  };
  return turned;
}

async function turnCall(record: OldRecord, where: Where): Promise<Turned> {
  const planned = low(words(record.status)) === "planned";
  const turned = empty(planned ? "task" : "call", (words(record.name) || "Call").slice(0, 200));
  const start = momentOf(record.dateStart) ?? momentOf(record.dateStartDate);
  const end = momentOf(record.dateEnd);
  if (!start) turned.problems.push("The start is missing.");
  const people = [
    ...(await all(where, "Contact", list(record.contactsIds))),
    ...(await all(where, "Lead", list(record.leadsIds))),
  ];
  const parent = await parentOf(record, where);
  const about = people[0] ?? (parent && (planned || ["contact", "lead"].includes(parent.type)) ? parent : null);
  const text = plainText(words(record.description));
  const base = { ...shared(record, where), recordType: about?.type ?? null, recordId: about?.id ?? null };
  if (planned) {
    turned.values = { ...base, name: turned.name, kind: "call", dueAt: start, notes: text.slice(0, 5000) || null, doneAt: null };
    return turned;
  }
  const seconds = start && end ? Math.round((+end - +start) / 1000) : null;
  turned.values = {
    ...{ ...base, direction: low(words(record.direction)) === "inbound" ? "in" : "out", startedAt: start },
    seconds: seconds !== null && seconds >= 0 && seconds < 86_400 ? seconds : null,
    result: low(words(record.status)) === "held" ? "answered" : "no_answer",
    note: [turned.name, text].filter(Boolean).join("\n").slice(0, 5000),
  };
  return turned;
}

async function turnTask(old: OldType, record: OldRecord, where: Where): Promise<Turned> {
  const isCase = old === "Case";
  const number = words(record.number);
  const title = words(record.name) || (isCase ? "Case" : "Task");
  const turned = empty("task", (isCase ? `Case${number ? ` ${number}` : ""}: ${title}` : title).slice(0, 200));
  const status = words(record.status);
  const over = isCase ? /^(closed|rejected|duplicate)$/i.test(status) : /^(completed|canceled|cancelled)$/i.test(status);
  const [person] = await all(where, "Contact", [record.contactId, ...list(record.contactsIds)]);
  const [lead] = await all(where, "Lead", [record.leadId]);
  const [company] = await all(where, "Account", [record.accountId]);
  const about = (await parentOf(record, where)) ?? person ?? lead ?? company ?? null;
  const priority = low(words(record.priority));
  const lines = [
    plainText(words(record.description)),
    ...(isCase || /cancel/i.test(status) ? [status && `Status: ${status}`] : []),
    ...(isCase ? [words(record.type) && `Type: ${words(record.type)}`] : []),
  ];
  turned.values = {
    ...{ name: turned.name, kind: "task", ...shared(record, where) },
    dueAt: momentOf(record.dateEnd) ?? momentOf(record.dateEndDate),
    priority: priority === "low" ? "LOW" : ["high", "urgent"].includes(priority) ? "HIGH" : "NORMAL",
    notes: lines.filter(Boolean).join("\n").slice(0, 5000) || null,
    doneAt: over ? (momentOf(record.dateCompleted) ?? lastChange(record, where)) : null,
    ...{ recordType: about?.type ?? null, recordId: about?.id ?? null },
  };
  return turned;
}
