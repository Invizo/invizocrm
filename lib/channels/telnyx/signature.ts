/**
 * Checks that a webhook really comes from Telnyx: Ed25519 over `{timestamp}|{raw body}`.
 * The body must be the bytes as received. Parsing and writing it again changes them and breaks the signature.
 */
import { createPublicKey, verify, type KeyObject } from "node:crypto";

export const SIGNATURE_HEADER = "telnyx-signature-ed25519";
export const TIMESTAMP_HEADER = "telnyx-timestamp";
export const MAX_AGE_SECONDS = 300;

/** What stands before the 32 bytes of an Ed25519 key in the format Node reads (RFC 8410). */
const KEY_PREFIX = Buffer.from("302a300506032b6570032100", "hex");

const bytesOf = (value: string, length: number): Buffer | null => {
  const text = value.trim();
  if (!/^[A-Za-z0-9+/]+={0,2}$/.test(text)) return null;
  const bytes = Buffer.from(text, "base64");
  return bytes.length === length ? bytes : null;
};

/** The public key as pasted from the Telnyx portal, or null when it is not one. */
export function readPublicKey(pasted: string): KeyObject | null {
  const bytes = bytesOf(pasted, 32);
  if (!bytes) return null;
  try {
    return createPublicKey({ key: Buffer.concat([KEY_PREFIX, bytes]), format: "der", type: "spki" });
  } catch {
    return null;
  }
}

export type SignatureResult = { ok: true } | { ok: false; reason: "missing" | "key" | "old" | "wrong" };

export function checkSignature(input: {
  body: string | Uint8Array;
  signature: string | null;
  timestamp: string | null;
  publicKey: string;
  now?: Date;
}): SignatureResult {
  if (!input.signature || !input.timestamp || !/^\d{1,12}$/.test(input.timestamp)) return { ok: false, reason: "missing" };
  const key = readPublicKey(input.publicKey);
  if (!key) return { ok: false, reason: "key" };
  const age = (input.now ?? new Date()).getTime() / 1000 - Number(input.timestamp);
  if (Math.abs(age) > MAX_AGE_SECONDS) return { ok: false, reason: "old" };
  const signature = bytesOf(input.signature, 64);
  const signed = Buffer.concat([Buffer.from(`${input.timestamp}|`), Buffer.from(input.body)]);
  return signature && verify(null, signed, key, signature) ? { ok: true } : { ok: false, reason: "wrong" };
}
