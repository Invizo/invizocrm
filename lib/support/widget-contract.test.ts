import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { PUBLIC_ACTIONS, WIDGET_KEY_PATTERN } from "@invizo/support-widget-types";

test("the built embed script accepts the same key shape the server issues", () => {
  const script = readFileSync("public/support-widget.js", "utf8");
  assert.ok(script.includes("wk_[A-Za-z0-9_-]{20,40}"), "rebuild with: pnpm --filter @invizo/widget build");
  assert.ok(WIDGET_KEY_PATTERN.test(`wk_${"a".repeat(24)}`));
  assert.ok(!WIDGET_KEY_PATTERN.test("wk_short"));
});

test("every public action in the contract has a handler", () => {
  const route = readFileSync("app/api/support-widget/[key]/[action]/route.ts", "utf8");
  for (const action of PUBLIC_ACTIONS) assert.ok(route.includes(`"${action}"`), action);
});
