import assert from "node:assert/strict";
import test from "node:test";
import { applyCards, isPanelShortcut, parseCards } from "./inbox-panel";

test("parseCards keeps only folded keys and survives bad input", () => {
  assert.deepEqual(parseCards('{"panel":true,"visitor":false,"x":"yes"}'), { panel: true });
  assert.deepEqual(parseCards("not json"), {});
  assert.deepEqual(parseCards("null"), {});
  assert.deepEqual(parseCards("[true]"), {});
});

test("applyCards folds and unfolds several keys at once", () => {
  assert.deepEqual(applyCards({ panel: true, website: true }, { panel: false, website: false }), {});
  assert.deepEqual(applyCards({}, { panel: true }), { panel: true });
  assert.deepEqual(applyCards({ help: true }, { visitor: true }), { help: true, visitor: true });
});

test("the ] shortcut is ignored in fields and with modifier keys", () => {
  const key = { key: "]", metaKey: false, ctrlKey: false, altKey: false };
  assert.equal(isPanelShortcut({ ...key, target: { tagName: "DIV" } }), true);
  assert.equal(isPanelShortcut({ ...key, target: null }), true);
  assert.equal(isPanelShortcut({ ...key, target: { tagName: "TEXTAREA" } }), false);
  assert.equal(isPanelShortcut({ ...key, target: { tagName: "INPUT" } }), false);
  assert.equal(isPanelShortcut({ ...key, target: { tagName: "DIV", isContentEditable: true } }), false);
  assert.equal(isPanelShortcut({ ...key, metaKey: true, target: { tagName: "DIV" } }), false);
  assert.equal(isPanelShortcut({ ...key, key: "[", target: { tagName: "DIV" } }), false);
});
