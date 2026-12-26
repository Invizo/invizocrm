import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { join } from "node:path";
import { generateWebhookSecret, signPayload } from "@/lib/webhooks/signing";
import { WEBHOOK_EVENTS, buildWebhookPayload, sampleTicket } from "@/lib/support/events";

const doc = readFileSync(join(process.cwd(), "docs/support-webhooks.md"), "utf8");

test("the Node snippet in docs/support-webhooks.md verifies a Support event signed by signing.ts", () => {
  const snippet = doc.match(/```js\n([\s\S]*?)```/)?.[1];
  assert.ok(snippet?.includes("function verifyInvizoSignature"));
  const verify = new Function("require", `${snippet}\nreturn verifyInvizoSignature;`)(createRequire(import.meta.url)) as (
    secret: string,
    body: string,
    header: string,
  ) => boolean;
  const secret = generateWebhookSecret();
  const body = JSON.stringify(
    buildWebhookPayload({ id: "evt_1", type: "conversation.solved", ticket: sampleTicket(), now: new Date() }),
  );
  assert.equal(verify(secret, body, signPayload(secret, body)), true);
  assert.equal(verify(secret, `${body}x`, signPayload(secret, body)), false);
  assert.equal(verify(secret, body, signPayload(secret, body, Math.floor(Date.now() / 1000) - 600)), false, "too old");
});

test("docs/support-webhooks.md lists every event and every field the payload has", () => {
  for (const event of WEBHOOK_EVENTS) assert.ok(doc.includes(`\`${event.type}\``), event.type);
  const example = JSON.parse(doc.match(/```json\n([\s\S]*?)```/)![1]);
  const real = buildWebhookPayload({
    id: "evt_1",
    type: "message.created",
    ticket: sampleTicket(),
    message: { id: "m", authorType: "VISITOR", body: "hi", createdAt: new Date() },
    now: new Date(),
  });
  const keys = (value: object) => Object.keys(value).sort();
  assert.deepEqual(keys(example), keys(real));
  assert.deepEqual(keys(example.data.conversation), keys(real.data.conversation));
  assert.deepEqual(keys(example.data.message), keys(real.data.message!));
});
