import { createHash, createHmac, randomBytes } from "node:crypto";
import { settings } from "@/lib/settings/env";

/** A random link token and the hash that is stored. The token itself exists only in the link. */
export function newToken(): { token: string; tokenHash: string } {
  const token = randomBytes(32).toString("base64url");
  return { token, tokenHash: hashToken(token) };
}

export const hashToken = (token: string) => createHash("sha256").update(token).digest("hex");

/** Keyed, so a copy of the table does not reveal which addresses tried to sign in. */
export const hashEmail = (email: string) =>
  createHmac("sha256", settings().APP_SECRET)
    .update(`email:${normalEmail(email)}`)
    .digest("hex");

export const normalEmail = (email: string) => email.trim().toLowerCase();
