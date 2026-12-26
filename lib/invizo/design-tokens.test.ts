import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { contrastFailures, contrastRatio } from "./contrast";
import { COLOR_TOKENS } from "./design-tokens";

test("globals.css declares the same colors", () => {
  const css = readFileSync("app/globals.css", "utf8");
  const declared = Object.fromEntries(
    [...css.matchAll(/^\s*(--color-[\w-]+):\s*light-dark\((#\w+),\s*(#\w+)\);/gm)].map(([, name, light, dark]) => [
      name,
      [light.toUpperCase(), dark.toUpperCase()],
    ]),
  );
  assert.deepEqual(declared, Object.fromEntries(Object.entries(COLOR_TOKENS).map(([name, pair]) => [name, [...pair]])));
});

test("every text and control color is readable in both themes", () => {
  assert.deepEqual([...contrastFailures("light"), ...contrastFailures("dark")], []);
});

test("the contrast values in DESIGN.md are true", () => {
  const rows = readFileSync("DESIGN.md", "utf8")
    .split("\n")
    .filter((line) => /^\| .*`#/.test(line));
  const surfaces: Record<string, [string, string]> = {};
  const wrong: string[] = [];
  let checked = 0;
  for (const row of rows) {
    const [, role, light, dark, contrast = ""] = row.split("|").map((cell) => cell.trim());
    const hexes = [light, dark].map((cell) => cell.match(/#[0-9A-F]{6}/gi) ?? []);
    if (/^(Page|Surface|Subtle surface)$/.test(role)) surfaces[role.split(" ")[0].toLowerCase()] = [hexes[0][0], hexes[1][0]];
    if (!contrast) continue;
    [...contrast.matchAll(/(\d+\.\d+)(?: on (\w+))?/g)].forEach(([, claimed, named], index) => {
      const later = /on (\w+)$/.exec(contrast)?.[1];
      const surface = surfaces[named ?? later ?? ""];
      const [text, background] = hexes[index].length === 2 ? hexes[index] : [hexes[index][0], surface?.[index] ?? "#FFFFFF"];
      const actual = contrastRatio(text, background).toFixed(2);
      if (actual !== claimed) wrong.push(`${role}: says ${claimed}, is ${actual}`);
      checked += 1;
    });
  }
  assert.deepEqual(wrong, []);
  assert.equal(checked, 20);
});
