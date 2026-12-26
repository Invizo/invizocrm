import assert from "node:assert/strict";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { after, before, test } from "node:test";
import { findPosition } from "@/lib/properties/position";

let answer: { status: number; body: string } = { status: 200, body: "[]" };
let asked: URL;
const server = createServer((request, response) => {
  asked = new URL(request.url!, "http://lookup");
  response.writeHead(answer.status, { "Content-Type": "application/json" }).end(answer.body);
});
let base = "";
before(async () => {
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}/search?key=abc`;
});
after(() => server.close());

const code = (expected: string) => (error: unknown) => (error as { code?: string }).code === expected;

test("the lookup gets the address and keeps the settings in its own address", async () => {
  answer = { status: 200, body: '[{"lat":"51.4545","lon":"-2.5879"}]' };
  assert.deepEqual(await findPosition("14 Harbour Street, Bristol", base), { latitude: 51.4545, longitude: -2.5879 });
  assert.equal(asked.searchParams.get("q"), "14 Harbour Street, Bristol");
  assert.equal(asked.searchParams.get("key"), "abc");
});

test("nothing found, a broken answer and no lookup each say so", async () => {
  answer = { status: 200, body: "[]" };
  await assert.rejects(findPosition("Nowhere 1", base), code("not_found"));
  answer = { status: 200, body: "<html>" };
  await assert.rejects(findPosition("Nowhere 1", base), code("lookup_failed"));
  answer = { status: 503, body: "[]" };
  await assert.rejects(findPosition("Nowhere 1", base), code("lookup_failed"));
  await assert.rejects(findPosition("Nowhere 1", undefined), code("no_lookup"));
});
