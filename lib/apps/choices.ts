/** Choices that the forms in the browser and the checks on the server share. Nothing here needs the server. */

/** After how many days a key ends. */
export const KEY_DAYS = [7, 30, 90, 365] as const;

/** How a registered app proves itself when it fetches tokens: not at all, or with a secret in the form or the header. */
export const SECRET_WAYS = ["none", "post", "basic"] as const;
export type SecretWay = (typeof SECRET_WAYS)[number];
