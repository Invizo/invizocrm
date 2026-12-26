import { test } from "node:test";
import assert from "node:assert/strict";
import { expandMacro } from "@/lib/support/macros";

test("macro fills visitor and agent name", () => {
  const out = expandMacro("Hi {{contact_name}}, it is {{ agent_name }}.", { visitorName: "Harbor Reed", agentName: "Priya" });
  assert.deepEqual(out, { text: "Hi Harbor Reed, it is Priya.", missing: [] });
});

test("macro keeps an unknown value visible and reports it", () => {
  const out = expandMacro("Hello {{contact_name}} from {{agent_name}}", { agentName: "Priya" });
  assert.equal(out.text, "Hello [visitor name] from Priya");
  assert.deepEqual(out.missing, ["contact_name"]);
});

test("macro leaves unknown placeholders alone", () => {
  assert.equal(expandMacro("{{order_id}}", {}).text, "{{order_id}}");
});
