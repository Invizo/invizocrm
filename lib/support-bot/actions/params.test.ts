import assert from "node:assert/strict";
import test from "node:test";
import { isIdentityName, paramsSchema, readArguments, readParams, type ActionParam } from "@/lib/support-bot/actions/params";

const params: ActionParam[] = [
  { name: "invoice_number", type: "number", description: "The invoice number", required: true },
  { name: "format", type: "string", description: "File format", required: false, options: ["pdf", "csv"] },
  { name: "resend", type: "boolean", description: "Send it again", required: false },
];

test("definitions: six at most, unique lowercase names, choices only for text", () => {
  assert.equal(paramsSchema.safeParse(params).success, true);
  assert.equal(
    paramsSchema.safeParse(Array.from({ length: 7 }, (_, i) => ({ name: `v${i}`, type: "string", description: "x" }))).success,
    false,
  );
  assert.equal(paramsSchema.safeParse([{ name: "Invoice", type: "string", description: "x" }]).success, false);
  assert.equal(paramsSchema.safeParse([params[0], params[0]]).success, false);
  assert.equal(paramsSchema.safeParse([{ name: "count", type: "number", description: "x", options: ["1"] }]).success, false);
});

test("definitions: a value that identifies the visitor is refused", () => {
  for (const name of ["visitor_key", "email", "phone", "visitor_id", "user_id", "visitor_email", "contact_name", "account"]) {
    assert.equal(isIdentityName(name), true, name);
    assert.equal(paramsSchema.safeParse([{ name, type: "string", description: "x" }]).success, false, name);
  }
  for (const name of ["invoice_number", "order_name", "shipping_method"]) assert.equal(isIdentityName(name), false, name);
});

test("stored definitions that no longer parse read as none", () => {
  assert.deepEqual(readParams("nonsense"), []);
  assert.equal(readParams(params).length, 3);
});

test("arguments are typed from text", () => {
  assert.deepEqual(
    readArguments(params, [
      { name: "invoice_number", value: "1042" },
      { name: "format", value: "pdf" },
      { name: "resend", value: "true" },
    ]),
    { ok: true, values: { invoice_number: 1042, format: "pdf", resend: true } },
  );
  // An optional value left empty is simply not sent.
  assert.deepEqual(
    readArguments(params, [
      { name: "invoice_number", value: "7" },
      { name: "format", value: "" },
    ]),
    { ok: true, values: { invoice_number: 7 } },
  );
});

test("arguments that do not fit refuse the run", () => {
  const bad = (proposed: { name: string; value: string }[]) =>
    assert.equal(readArguments(params, proposed).ok, false, JSON.stringify(proposed));
  bad([]);
  bad([{ name: "invoice_number", value: "ten" }]);
  bad([
    { name: "invoice_number", value: "1" },
    { name: "format", value: "docx" },
  ]);
  bad([
    { name: "invoice_number", value: "1" },
    { name: "resend", value: "yes" },
  ]);
  bad([
    { name: "invoice_number", value: "1" },
    { name: "visitorKey", value: "visitor-other" },
  ]);
  bad([
    { name: "invoice_number", value: "1" },
    { name: "format", value: "x".repeat(501) },
  ]);
});
