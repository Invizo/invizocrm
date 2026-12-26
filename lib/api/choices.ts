// Browser safe: the choices of an API key, shared by the form and the server.

/** What a key can be allowed to use, in the order of the form. Each is also the name of its address in the plural. */
export const API_TYPES = ["lead", "contact", "company", "property", "request", "deal", "offer", "event", "task", "note"] as const;
export type ApiType = (typeof API_TYPES)[number];

/** Every key has an end date. */
export const API_KEY_DAYS = [30, 90, 365] as const;

export const API_VERSION = "v1";
/** The header that makes a repeated create safe. */
export const REQUEST_KEY_HEADER = "Idempotency-Key";
