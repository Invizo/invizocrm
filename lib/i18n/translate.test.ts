import { test } from "node:test";
import assert from "node:assert/strict";
import { createTranslator, mergeMessages, placeholdersOf } from "@/lib/i18n/translate";

const english = {
  save: "Save",
  hello: "Hello {name}",
  leads: { one: "{count} lead", other: "{count} leads" },
};

test("placeholders are filled and plural wording follows the count", () => {
  const t = createTranslator("en", english);
  assert.equal(t("hello", { name: "Ada" }), "Hello Ada");
  assert.equal(t("leads", { count: 1 }), "1 lead");
  assert.equal(t("leads", { count: 2 }), "2 leads");
});

test("a missing translation shows the English text", () => {
  const merged = mergeMessages(english, { save: "Speichern", hello: "" });
  const t = createTranslator("en", merged);
  assert.equal(t("save"), "Speichern");
  assert.equal(t("hello", { name: "Ada" }), "Hello Ada");
  assert.equal(t("leads", { count: 2 }), "2 leads");
});

test("a translation of the wrong kind is ignored", () => {
  const merged = mergeMessages(english, { leads: "Kontakte", save: { other: "x" } });
  assert.deepEqual(merged, english);
});

test("a missing plural category falls back to other", () => {
  const t = createTranslator("en", { items: { other: "{count} items" } });
  assert.equal(t("items", { count: 1 }), "1 items");
});

test("a missing value or key never shows a placeholder or key name", () => {
  const t = createTranslator("en", english);
  assert.equal(t("hello"), "Hello ");
  assert.equal((t as (key: string) => string)("nope"), "");
});

test("placeholdersOf lists each name once", () => {
  assert.deepEqual(placeholdersOf("{b} and {a} and {b}"), ["a", "b"]);
});
