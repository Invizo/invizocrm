import { createCipheriv, createDecipheriv, randomBytes } from "node:crypto";
import { forbidden } from "@/lib/http/errors";
import { settings } from "@/lib/settings/env";

/** Secrets of other systems are stored with AES-256-GCM. `purpose` binds a value to its place, so it cannot be moved to another one. */
const key = () => Buffer.from(settings().ENCRYPTION_KEY, "hex");

/** Locks a value the product made itself. For what a person typed, `encrypt` is the right one. */
export function seal(text: string, purpose: string): string {
  const iv = randomBytes(12);
  const cipher = createCipheriv("aes-256-gcm", key(), iv).setAAD(Buffer.from(purpose));
  const body = Buffer.concat([cipher.update(text, "utf8"), cipher.final()]);
  return `v1.${Buffer.concat([iv, cipher.getAuthTag(), body]).toString("base64url")}`;
}

/** Visitors of the demo are strangers, and a key or password typed there would lie on a server that is not theirs. */
export function encrypt(text: string, purpose: string): string {
  if (settings().DEMO_MODE) throw forbidden("The demo stores no keys or passwords.");
  return seal(text, purpose);
}

export function decrypt(stored: string, purpose: string): string {
  const bytes = Buffer.from(stored.replace(/^v1\./, ""), "base64url");
  const decipher = createDecipheriv("aes-256-gcm", key(), bytes.subarray(0, 12))
    .setAAD(Buffer.from(purpose))
    .setAuthTag(bytes.subarray(12, 28));
  return Buffer.concat([decipher.update(bytes.subarray(28)), decipher.final()]).toString("utf8");
}

/** The stored value, or null when there is none or it cannot be read, for example after the key was replaced. */
export function readSecret(stored: string | null | undefined, purpose: string): string | null {
  if (!stored) return null;
  try {
    return decrypt(stored, purpose);
  } catch {
    return null;
  }
}

/** Enough of a secret for its owner to recognise it, never enough to use it. */
export const secretHint = (secret: string) =>
  secret.length < 12 ? `…${secret.slice(-2)}` : `${secret.slice(0, 3)}…${secret.slice(-4)}`;
