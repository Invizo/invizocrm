// Browser safe. The same checks run in the form and on the server, so they cannot disagree.
import { parsePhoneNumberFromString, type CountryCode } from "libphonenumber-js/min";
import { isDay } from "@/lib/calendar/time";
import type { FieldDef, RecordDefinition } from "@/lib/records/definitions";

/** "(305) 555-0100" with country US becomes "+13055550100". Null when it cannot be a phone number. */
export function toInternational(value: string, country: string): string | null {
  const found = parsePhoneNumberFromString(value, country as CountryCode);
  return found?.isPossible() ? found.number : null;
}

const EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const CURRENCY = /^[A-Z]{3}$/;
const MONEY = /^\d{1,12}(\.\d{1,2})?$/;

type Checked = { value: unknown } | { error: string };

/** Lists may be typed as one string with commas or new lines. */
const parts = (value: unknown): string[] =>
  [...(Array.isArray(value) ? value : String(value ?? "").split(/[,;\n]/))].map((entry) => String(entry).trim()).filter(Boolean);

export function checkValue(field: FieldDef, raw: unknown, country: string): Checked {
  if (
    field.kind === "emails" ||
    field.kind === "phones" ||
    field.kind === "words" ||
    field.kind === "multi" ||
    field.kind === "links"
  ) {
    const found: string[] = [];
    for (const entry of parts(raw)) {
      if (field.kind === "emails") {
        if (!EMAIL.test(entry) || entry.length > 200) return { error: `"${entry}" is not an email address.` };
        found.push(entry.toLowerCase());
      } else if (field.kind === "phones") {
        const phone = toInternational(entry, country);
        if (!phone) return { error: `"${entry}" is not a phone number.` };
        found.push(phone);
      } else if (field.kind === "multi") {
        if (!field.options?.includes(entry)) return { error: "Choose from the list." };
        found.push(entry);
      } else if (entry.length > 60) return { error: "Keep each one under 60 characters." };
      else found.push(entry);
    }
    const value = [...new Set(found)].slice(0, 30);
    return field.required && !value.length ? { error: "Fill this in." } : { value };
  }

  if (field.kind === "flag") return { value: raw === true || ["true", "yes", "1"].includes(String(raw).toLowerCase()) };

  const text = String(raw ?? "").trim();
  if (!text) return field.required ? { error: "Fill this in." } : { value: null };
  switch (field.kind) {
    case "email":
      return EMAIL.test(text) && text.length <= 200 ? { value: text.toLowerCase() } : { error: "Enter an email address." };
    case "phone": {
      const phone = toInternational(text, country);
      return phone ? { value: phone } : { error: "Enter a phone number." };
    }
    case "money":
      return MONEY.test(text.replace(/[\s,]/g, ""))
        ? { value: text.replace(/[\s,]/g, "") }
        : { error: "Enter an amount, for example 450000." };
    case "currency":
      return CURRENCY.test(text) ? { value: text } : { error: "Choose a currency." };
    case "number": {
      const plain = text.replace(/[\s,]/g, "");
      if (!/^\d{1,9}$/.test(plain)) return { error: "Enter a whole number." };
      return Number(plain) <= (field.limit ?? 100_000_000) ? { value: Number(plain) } : { error: "This number is too large." };
    }
    case "decimal": {
      const limit = field.limit ?? Infinity;
      return /^-?\d{1,9}(\.\d{1,12})?$/.test(text) && Math.abs(Number(text)) <= limit
        ? { value: Number(text) }
        : { error: `Enter a number between -${limit} and ${limit}.` };
    }
    case "day":
      return isDay(text.slice(0, 10)) ? { value: new Date(text.slice(0, 10)) } : { error: "Choose a day." };
    case "link":
      return text.length <= 40 ? { value: text } : { error: "Choose from the list." };
    case "select":
      return field.options?.includes(text) ? { value: text } : { error: "Choose from the list." };
    default:
      return text.length <= (field.kind === "longtext" ? 5000 : 200) ? { value: text } : { error: "This is too long." };
  }
}

/**
 * Checks what was typed. `partial` leaves absent fields alone, for changes; otherwise required fields must be there.
 * Fields the definition does not know, or that the app sets itself, are ignored.
 */
export function checkRecord(
  definition: RecordDefinition,
  input: Record<string, unknown>,
  country: string,
  partial = false,
): { values: Record<string, unknown>; errors: Record<string, string> } {
  const values: Record<string, unknown> = {};
  const errors: Record<string, string> = {};
  for (const field of definition.fields) {
    if (field.readOnly || (!(field.name in input) && (partial || !field.required))) continue;
    if (!partial && (field.later || (field.hasDefault && !input[field.name]))) continue;
    const checked = checkValue(field, input[field.name], country);
    if ("error" in checked) errors[field.name] = checked.error;
    else values[field.name] = checked.value;
  }
  // A lead nobody can reach is of no use.
  if (definition.type === "lead" && !partial && !values.email && !values.phone && !errors.email && !errors.phone)
    errors.phone = "Enter a phone number or an email address.";
  for (const [low, high] of [
    ["priceMin", "priceMax"],
    ["sizeMin", "sizeMax"],
  ])
    if (values[low] && values[high] && Number(values[low]) > Number(values[high]))
      errors[high] = "The highest is below the lowest.";
  return { values, errors };
}
