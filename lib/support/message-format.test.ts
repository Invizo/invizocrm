import assert from "node:assert/strict";
import test from "node:test";
import { isLongMessage, messageWords, parseInline, parseMessage } from "./message-format";

test("paragraphs split on blank lines and keep single line breaks", () => {
  const blocks = parseMessage("Hello there.\nSecond line.\n\n\nNew paragraph.");
  assert.equal(blocks.length, 2);
  assert.deepEqual(blocks[0], { kind: "p", inline: [{ kind: "text", text: "Hello there.\nSecond line." }] });
});

test("bullets and numbered steps become lists", () => {
  const blocks = parseMessage("Do this:\n- Open Issues\n- Click **Send**\n1. First\n2) Second\nDone.");
  assert.deepEqual(
    blocks.map((b) => b.kind),
    ["p", "ul", "ol", "p"],
  );
  const ul = blocks[1];
  assert.ok(ul.kind === "ul");
  assert.deepEqual(ul.items[1], [
    { kind: "text", text: "Click " },
    { kind: "bold", text: "Send" },
  ]);
  const ol = blocks[2];
  assert.ok(ol.kind === "ol");
  assert.equal(ol.start, 1);
  assert.equal(ol.items.length, 2);
});

test("links: bare addresses lose closing punctuation, only http(s) is linked", () => {
  assert.deepEqual(parseInline("See https://example.com/a?b=1."), [
    { kind: "text", text: "See " },
    { kind: "link", text: "https://example.com/a?b=1", href: "https://example.com/a?b=1" },
    { kind: "text", text: "." },
  ]);
  assert.deepEqual(parseInline("[Guide](https://example.com/g) and `code`"), [
    { kind: "link", text: "Guide", href: "https://example.com/g" },
    { kind: "text", text: " and " },
    { kind: "code", text: "code" },
  ]);
  assert.deepEqual(parseInline("[x](javascript:alert(1))"), [{ kind: "text", text: "[x](javascript:alert(1))" }]);
});

test("text with nothing to format comes back unchanged", () => {
  assert.deepEqual(parseInline("2 * 3 * 4 and a_b"), [{ kind: "text", text: "2 * 3 * 4 and a_b" }]);
  assert.deepEqual(parseMessage(""), []);
});

test("a message is written out in whole words, with its marks never cut in two", () => {
  const body = "It is **south facing**, see [the plan](https://homes.example/plan).\n- two `beds`\n- a * b";
  const words = messageWords(body);
  assert.equal(words.join(""), body);
  assert.ok(words.includes("**south facing**"));
  assert.ok(words.includes("[the plan](https://homes.example/plan)"));
  assert.ok(words.includes("`beds`\n"));
  assert.deepEqual(messageWords(""), []);
});

test("long messages are folded", () => {
  assert.equal(isLongMessage("short"), false);
  assert.equal(isLongMessage("x".repeat(701)), true);
  assert.equal(isLongMessage(Array(13).fill("line").join("\n")), true);
});
