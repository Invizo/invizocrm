import { EVENT_TYPES } from "@/lib/calendar/words";
import { OFFER_STATUSES } from "@/lib/deals/words";
import type { HistoryRow } from "@/lib/history/read";
import { DEFINITIONS } from "@/lib/records/definitions";

const VERBS: Record<string, string> = {
  created: "Created",
  updated: "Changed",
  assigned: "Assigned",
  deleted: "Deleted",
  restored: "Restored",
  archived: "Archived",
  exported: "Exported",
  imported: "Imported",
  import_undone: "Undid import of",
  moved_in: "Moved in",
  move_undone: "Undid moving in of",
  merged: "Merged",
  erased: "Erased",
  cancelled: "Cancelled",
  completed: "Completed",
  sent: "Sent homes for",
  emailed: "Sent an email to",
  messaged: "Sent a message to",
  whatsapp_opened: "Opened WhatsApp for",
  reopened: "Reopened",
  converted: "Converted",
  linked: "Linked a conversation to",
  unlinked: "Took a conversation off",
  invited: "Invited",
  joined: "Joined:",
  deactivated: "Deactivated",
  reactivated: "Reactivated",
  removed: "Removed",
  password_link: "Sent a new-password link to",
  two_step_off: "Turned off two-step sign-in for",
  logged_in_as: "Logged in as",
  session_ended: "Ended a session of",
  settings: "Changed settings of",
};
const KINDS: Record<string, string> = {
  move: "",
  outgoing_feed: "outgoing feed",
  sign_in: "",
  person: "",
  invitation: "",
  workspace: "workspace",
  commission: "commission of",
  feed: "listing feed",
};

/** "Changed lead Ana Lopez" from a history entry. */
export function historySentence(entry: Pick<HistoryRow, "action" | "recordType" | "recordLabel">): string {
  const kind = KINDS[entry.recordType] ?? entry.recordType;
  return [VERBS[entry.action] ?? entry.action, kind, entry.recordLabel].filter(Boolean).join(" ");
}

const FIELDS: Record<string, string> = {
  companyIds: "companies",
  branch: "is a branch",
  enquiryAgain: "same enquiry again",
  telnyxAccount: "Telnyx account",
  channelNumber: "phone number",
  matching: "matching",
  homesInFeed: "homes in the feed",
  homes: "homes of the feed",
  serverKey: "key of the file server",
  listingSource: "listing feed",
  channelBot: "chatbot on this number",
  ownerIds: "owners",
  contactId: "contact",
  propertyId: "property",
  agentIds: "agents",
  contactIds: "contacts",
  startsAt: "start",
  timeNotKept: "time set in the outside calendar and not kept",
  endsAt: "end",
  dueAt: "due",
  closeOn: "expected closing",
  closedOn: "closing date",
  expiresAt: "expires",
  offeredOn: "date of the offer",
  stuckAfterDays: "stuck after days",
  priceMin: "lowest price",
  priceMax: "highest price",
  sizeMin: "smallest size",
  sizeMax: "largest size",
  bedroomsMin: "bedrooms, at least",
  bathroomsMin: "bathrooms, at least",
};

/** Fields that hold a price or a budget. */
export const AMOUNTS: ReadonlySet<string> = new Set([
  ...Object.values(DEFINITIONS).flatMap(({ fields }) => fields.filter(({ kind }) => kind === "money").map(({ name }) => name)),
  "amount",
  "paid",
]);

/** Whether a stored value is a moment, or a day that is the same everywhere: "closedOn" and "moveDate" have no time. */
export function whenKind(field: string, value: unknown): "day" | "moment" | null {
  if (typeof value !== "string") return null;
  if (/^\d{4}-\d\d-\d\d$/.test(value)) return "day";
  if (!/^\d{4}-\d\d-\d\dT[\d:.]+Z$/.test(value)) return null;
  return /(On|Date)$/.test(field) ? "day" : "moment";
}

/** Choices are stored as codes. "UNDER_OFFER" reads "Under offer"; text people typed stays as it is. */
const CODES: ReadonlySet<string> = new Set([
  ...Object.values(DEFINITIONS).flatMap((definition) => definition.fields.flatMap((field) => field.options ?? [])),
  ...EVENT_TYPES,
  ...OFFER_STATUSES,
]);
const codeWords = (code: string): string => {
  const words = code.replace(/_/g, " ").toLowerCase();
  return words.charAt(0).toUpperCase() + words.slice(1);
};

/** "nextStep" and "next_step" read "Next step". */
export function fieldWords(field: string): string {
  const words = (FIELDS[field] ?? field)
    .replace(/^custom\./, "")
    .replace(/([a-z])([A-Z])/g, "$1 $2")
    .replace(/_/g, " ")
    .toLowerCase();
  return words.charAt(0).toUpperCase() + words.slice(1);
}

export function valueWords(value: unknown, names: ReadonlyMap<string, string> = new Map()): string {
  if (value === null || value === undefined || value === "") return "empty";
  if (Array.isArray(value)) return value.length ? value.map((entry) => valueWords(entry, names)).join(", ") : "empty";
  if (typeof value === "boolean") return value ? "yes" : "no";
  if (typeof value === "object")
    return (
      Object.values(value)
        .filter((entry) => entry !== null && entry !== "")
        .map((entry) => valueWords(entry, names))
        .join(" ") || "empty"
    );
  const text = String(value);
  return names.get(text) ?? (CODES.has(text) ? codeWords(text) : text);
}
