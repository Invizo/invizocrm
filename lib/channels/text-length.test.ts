import assert from "node:assert/strict";
import { test } from "node:test";
import { textLength } from "@/lib/channels/text-length";

const parts = (text: string) => textLength(text).parts;

test("a plain text fits 160 characters, a longer one 153 in each part", () => {
  assert.equal(parts(""), 0);
  assert.equal(parts("a".repeat(160)), 1);
  assert.equal(parts("a".repeat(161)), 2);
  assert.equal(parts("a".repeat(306)), 2);
  assert.equal(parts("a".repeat(307)), 3);
  assert.equal(textLength("a".repeat(100)).left, 60);
});

test("one unusual character makes the text shorter, and is named", () => {
  assert.equal(parts("Grüße aus Köln, 5 m²".replace("²", "2")), 1);
  assert.deepEqual(textLength("Yarın görüşürüz").unusual, ["ı", "ş"]);
  assert.equal(parts("ş" + "a".repeat(69)), 1);
  assert.equal(parts("ş" + "a".repeat(70)), 2);
});

test("characters of two places count twice and are not cut in half", () => {
  assert.equal(parts("€".repeat(80)), 1);
  assert.equal(parts("€".repeat(81)), 2);
  // 153 is odd, so 76 euro signs fit in one part.
  assert.equal(parts("€".repeat(152)), 2);
  assert.equal(parts("€".repeat(153)), 3);
  assert.equal(parts("🏠".repeat(35)), 1);
  assert.equal(parts("🏠".repeat(66)), 2);
  assert.equal(parts("🏠".repeat(67)), 3);
});
