import assert from "node:assert/strict";
import { test } from "node:test";
import { fits, notFitting } from "./licenses";
import { findForeign, findOriginGaps, readOrigins } from "./origin";
import { findSecrets } from "./secrets";

// Put together at run time, so the check does not find its own examples.
const planted = {
  "Anthropic key": ["sk-", "ant-api03-", "x".repeat(40)].join(""),
  "AWS access key": ["AK", "IA", "ABCDEFGHIJKLMNOP"].join(""),
  "private key": ["-----BEGIN ", "PRIVATE KEY-----"].join(""),
  "GitHub token": ["gh", "p_", "a".repeat(36)].join(""),
  "password in an address": ["postgresql://crm:", "hunter2hunter2", "@db.internal/crm"].join(""),
  "64 character hex key": ["APP_SECRET=", "ab".repeat(32)].join(""),
};

test("each planted secret is found with file and line, without its value", () => {
  for (const [what, value] of Object.entries(planted)) {
    const found = findSecrets("lib/a.ts", `const a = 1;\nconst b = "${value}";`);
    assert.ok(
      found.some((hit) => hit.what === what && hit.line === 2),
      `${what} was not found`,
    );
    assert.ok(!JSON.stringify(found).includes(value));
  }
});

test("real email addresses are found, example addresses are not", () => {
  assert.equal(findSecrets("a.ts", ["ana.lopez", "realty-miami.com"].join("@")).length, 1);
  assert.deepEqual(findSecrets("a.ts", "ana@example.com crm@mail.example.org x@assign.test next@16.5.3"), []);
});

test("private words are found in any case", () => {
  assert.equal(findSecrets("a.md", "Contract with Client-Name GmbH", ["client-name"]).length, 1);
});

test("a package with a license that does not fit is named", () => {
  const wrong = notFitting([
    { name: "good", version: "1.0.0", license: "MIT" },
    { name: "closed", version: "2.0.0", license: "BUSL-1.1" },
    { name: "unknown", version: "3.0.0", license: "Unknown" },
  ]);
  assert.deepEqual(
    wrong.map((entry) => entry.name),
    ["closed", "unknown"],
  );
});

test("license choices are read", () => {
  assert.ok(fits("(MIT OR SSPL-1.0)"));
  assert.ok(!fits("MIT AND SSPL-1.0"));
  assert.ok(fits("(BSD-3-Clause AND Apache-2.0)"));
});

test("foreign code is found", () => {
  assert.equal(findForeign("lib/x.ts", "// This file is part of EspoCRM.").length, 1);
  assert.equal(findForeign("components/x.tsx", "/* NextAdmin Pro */").length, 1);
  assert.equal(findForeign("lib/support/x.ts", "const merchant = 1;").length, 1);
  assert.deepEqual(findForeign("lib/x.ts", "const contact = 1;"), []);
});

test("the origin list is read and must match the files", () => {
  const origins = readOrigins(
    "| Here | There | Commit |\n|---|---|---|\n| `lib/support/a.ts` | `lib/support/a.ts` | `4106f05f` |",
  );
  assert.deepEqual(origins, [{ path: "lib/support/a.ts", from: "lib/support/a.ts", commit: "4106f05f" }]);
  assert.equal(findOriginGaps(origins, () => false).length, 1);
  assert.equal(findOriginGaps(origins, () => true).length, 0);
});
