import { test } from "node:test";
import assert from "node:assert/strict";
import { createHmac } from "node:crypto";
import { generateWebhookSecret, signPayload, verifySignature } from "@/lib/webhooks/signing";

test("known vector", () => {
  // HMAC-SHA256(key "whsec_test", message '1700000000.{"a":1}'), computed with openssl-compatible HMAC.
  assert.equal(
    signPayload("whsec_test", '{"a":1}', 1700000000),
    "t=1700000000,v1=38877139021993b830af32feea6e18a8da83eb2f6e49ee50bd9e4cf4ca4d3789",
  );
});

test("an independent HMAC over '<t>.<body>' matches v1, and the receiver check accepts it", () => {
  const secret = generateWebhookSecret();
  assert.match(secret, /^whsec_[A-Za-z0-9_-]{43}$/);
  const body = JSON.stringify({ id: "evt_1", type: "conversation.created" });
  const header = signPayload(secret, body, 1700000000);
  const v1 = header.split("v1=")[1];
  assert.equal(v1, createHmac("sha256", secret).update(`1700000000.${body}`).digest("hex"));
  assert.equal(verifySignature(secret, body, header, 1700000100), true);
  assert.equal(verifySignature(secret, body, header, 1700000000 + 301), false, "older than 5 minutes");
  assert.equal(verifySignature(secret, `${body} `, header, 1700000100), false, "body changed");
  assert.equal(verifySignature(generateWebhookSecret(), body, header, 1700000100), false, "other secret");
});
