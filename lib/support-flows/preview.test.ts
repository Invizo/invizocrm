import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import type { Definition } from "./definition";
import { previewBooked, previewPress, previewStart, previewType } from "./preview";

const draft: Definition = {
  trigger: { type: "new" },
  steps: [
    {
      id: "b",
      type: "buttons",
      text: "Pick",
      options: [
        {
          id: "bill",
          label: "Billing",
          steps: [
            { id: "q", type: "ask", text: "Email?", detail: "email" },
            { id: "p", type: "person", priority: "HIGH", tag: "billing" },
          ],
        },
        { id: "art", label: "Help", steps: [{ id: "a", type: "article", articleId: "x" }] },
      ],
    },
  ],
};

test("the preview walks a draft and says what a real chat would do", () => {
  let preview = previewStart(draft, { x: "Reinstalling" });
  assert.equal(preview.at?.id, "b");
  preview = previewType(draft, preview, "billing", {});
  preview = previewType(draft, preview, "nonsense", {});
  assert.match(preview.error!, /not an email/);
  preview = previewType(draft, preview, "ann@example.com", {});
  assert.equal(preview.at, null);
  assert.equal(preview.lines.at(-1)?.text, "A real chat would be handed to a person here, with priority high, tag “billing”.");

  const helped = previewPress(draft, previewStart(draft, {}), "art", { x: "Reinstalling" });
  assert.deepEqual(
    helped.lines.slice(-2).map((l) => l.text),
    ["Shared article: Reinstalling", "The flow finishes here."],
  );
  assert.match(previewType(draft, previewStart(draft, {}), "something else", {}).lines.at(-1)!.text, /the buttons stay/);
});

test("the preview says which properties a visitor would see, and steps past the viewing", () => {
  const viewing: Definition = {
    trigger: { type: "pages", values: ["/homes/*"] },
    steps: [
      { id: "h", type: "homes", text: "Have a look", purpose: "SALE", area: "Porto", bedrooms: 2, maxPrice: 300_000 },
      { id: "v", type: "viewing", text: "When suits you?" },
      { id: "m", type: "message", text: "See you there" },
      { id: "e", type: "end" },
    ],
  };
  const first = previewStart(viewing, {});
  assert.equal(first.at?.id, "v");
  const words = first.lines.map((l) => l.text).join("\n");
  assert.match(words, /for sale/i);
  assert.match(words, /Porto/);
  const typed = previewType(viewing, first, "Tuesday at ten", {});
  assert.equal(typed.at?.id, "v");
  const booked = previewBooked(viewing, first, {});
  assert.equal(booked.at, null);
  assert.deepEqual(
    booked.lines.slice(-3).map((l) => l.text),
    ["The viewing is booked.", "See you there", "The flow finishes here."],
  );
  assert.equal(previewBooked(draft, previewStart(draft, {}), {}).at?.id, "b");
});

// Writing nothing is a matter of what the preview can reach at all: only the pure parts of the flow engine, and no request.
test("the preview cannot store or send anything", () => {
  const imports = (path: string) =>
    [...readFileSync(path, "utf8").matchAll(/^import (?!type ).*?from "([^"]+)";/gm)].map((m) => m[1]);
  assert.deepEqual(imports("lib/support-flows/preview.ts").sort(), ["./definition", "./engine"]);
  assert.deepEqual(imports("lib/support-flows/engine.ts"), []);
  assert.deepEqual(imports("lib/support-flows/definition.ts").sort(), ["@/lib/records/definitions", "zod"]);
  assert.deepEqual(imports("components/invizo/support/flows/flow-preview.tsx").sort(), [
    "@/lib/i18n/client",
    "@/lib/support-flows/preview",
    "react",
  ]);
  for (const path of [
    "lib/support-flows/preview.ts",
    "lib/support-flows/engine.ts",
    "components/invizo/support/flows/flow-preview.tsx",
  ]) {
    assert.doesNotMatch(readFileSync(path, "utf8"), /fetch\(|XMLHttpRequest|sendBeacon|localStorage|prisma/, path);
  }
});
