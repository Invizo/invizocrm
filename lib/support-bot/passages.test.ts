import { test } from "node:test";
import assert from "node:assert/strict";
import { splitIntoPassages } from "@/lib/support-bot/passages";

test("empty and whitespace input gives no passages", () => {
  assert.deepEqual(splitIntoPassages({ title: "T", markdown: "" }), []);
  assert.deepEqual(splitIntoPassages({ title: "T", markdown: "  \n\n " }), []);
});

test("headings build a trail and each passage keeps the link", () => {
  const md = "Intro text.\n\n## Install\n\nRun it.\n\n### Windows\n\nUse the exe.\n\n## Billing\n\nPay monthly.";
  const out = splitIntoPassages({ title: "Guide", markdown: md, link: "/a" });
  assert.deepEqual(
    out.map((p) => p.heading),
    ["Guide", "Guide > Install", "Guide > Install > Windows", "Guide > Billing"],
  );
  assert.ok(out.every((p) => p.link === "/a"));
  assert.equal(out[2].body, "Use the exe.");
});

test("a long section is split under the word cap and a giant paragraph too", () => {
  const sentence = "This sentence has exactly seven words. ";
  const para = sentence.repeat(120);
  const out = splitIntoPassages({ title: "T", markdown: `${para}\n\n${para}` });
  assert.ok(out.length >= 3);
  assert.ok(out.every((p) => p.body.split(/\s+/).length <= 350));
  const blob = splitIntoPassages({ title: "T", markdown: "word ".repeat(1000) });
  assert.ok(blob.length >= 3 && blob.every((p) => p.body.split(/\s+/).length <= 350));
});

test("tables stay in one passage and code blocks do not start sections", () => {
  const md = "## Plans\n\n| Plan | Price |\n|---|---|\n| Pro | $9 |\n\n```\n# not a heading\n```";
  const out = splitIntoPassages({ title: "T", markdown: md });
  assert.equal(out.length, 1);
  assert.match(out[0].body, /\| Pro \| \$9 \|/);
  assert.match(out[0].body, /# not a heading/);
});
