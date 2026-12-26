import assert from "node:assert/strict";
import { generateKeyPairSync, sign } from "node:crypto";
import { test } from "node:test";
import { checkSignature, readPublicKey } from "@/lib/channels/telnyx/signature";

const pair = () => {
  const { publicKey, privateKey } = generateKeyPairSync("ed25519");
  return { pasted: publicKey.export({ format: "der", type: "spki" }).subarray(12).toString("base64"), privateKey };
};
const { pasted, privateKey } = pair();
const now = new Date("2026-12-25T12:00:00Z");
const at = (seconds: number) => String(now.getTime() / 1000 + seconds);
const body = '{"data":{"id":"e1","payload":{"text":"Grüße, is it still free?"}}}';
const signed = (timestamp: string, text = body, key = privateKey) =>
  sign(null, Buffer.from(`${timestamp}|${text}`), key).toString("base64");
const check = (over: Partial<Parameters<typeof checkSignature>[0]> = {}) =>
  checkSignature({ body, signature: signed(at(0)), timestamp: at(0), publicKey: pasted, now, ...over });

test("a message signed by Telnyx passes, as text and as bytes", () => {
  assert.deepEqual(check(), { ok: true });
  assert.deepEqual(check({ body: Buffer.from(body), publicKey: ` ${pasted}\n` }), { ok: true });
});

test("a changed body, another key and a changed time are refused", () => {
  assert.deepEqual(check({ body: body.replace("free", "sold") }), { ok: false, reason: "wrong" });
  assert.deepEqual(check({ signature: signed(at(0), body, pair().privateKey) }), { ok: false, reason: "wrong" });
  assert.deepEqual(check({ timestamp: at(1) }), { ok: false, reason: "wrong" });
  assert.deepEqual(check({ signature: "not a signature" }), { ok: false, reason: "wrong" });
});

test("a recorded message sent again after five minutes is refused", () => {
  assert.deepEqual(check({ timestamp: at(-299), signature: signed(at(-299)) }), { ok: true });
  assert.deepEqual(check({ timestamp: at(-301), signature: signed(at(-301)) }), { ok: false, reason: "old" });
  assert.deepEqual(check({ timestamp: at(301), signature: signed(at(301)) }), { ok: false, reason: "old" });
});

test("missing headers and a wrong key are named", () => {
  assert.deepEqual(check({ signature: null }), { ok: false, reason: "missing" });
  assert.deepEqual(check({ timestamp: "soon" }), { ok: false, reason: "missing" });
  assert.deepEqual(check({ publicKey: "KEY0123" }), { ok: false, reason: "key" });
  assert.equal(readPublicKey(""), null);
});
