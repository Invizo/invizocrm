import assert from "node:assert/strict";
import test from "node:test";
import { contrastRatio } from "@/lib/invizo/contrast";
import { COLOR_TOKENS } from "@/lib/invizo/design-tokens";
import { chatAccent } from "@/lib/support/widget-accent";

const backgrounds = ["#ffffff", COLOR_TOKENS["--color-shell-subtle"][0]];

test("a pale accent gets dark text and is not used as text itself", () => {
  const pale = chatAccent("#facc15");
  assert.equal(pale.onAccent, COLOR_TOKENS["--color-shell-text"][0]);
  assert.equal(pale.accentText, COLOR_TOKENS["--color-shell-text"][0]);
});

test("a dark accent keeps white text and stays the text color", () => {
  const dark = chatAccent("#14532d");
  assert.equal(dark.onAccent, "#FFFFFF");
  assert.equal(dark.accentText, "#14532d");
});

test("an empty or malformed accent falls back to the product's color", () => {
  for (const value of [null, undefined, "", "red", "#12345"])
    assert.equal(chatAccent(value).accent, COLOR_TOKENS["--color-brand-600"][0]);
});

test("text on and in any accent keeps 4.5 to 1", () => {
  const steps = [0, 51, 85, 102, 119, 136, 153, 187, 221, 255];
  const hex = (n: number) => n.toString(16).padStart(2, "0");
  for (const r of steps)
    for (const g of steps)
      for (const b of steps) {
        const chosen = `#${hex(r)}${hex(g)}${hex(b)}`;
        const { accent, onAccent, accentDeep, accentText } = chatAccent(chosen);
        assert.ok(contrastRatio(onAccent, accent) >= 4.5, `${onAccent} on ${accent}`);
        assert.ok(contrastRatio(onAccent, accentDeep) >= 4.5, `${onAccent} on ${accentDeep}`);
        for (const background of backgrounds)
          assert.ok(contrastRatio(accentText, background) >= 4.5, `${accentText} for ${chosen} on ${background}`);
      }
});
