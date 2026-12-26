import { test } from "node:test";
import assert from "node:assert/strict";
import { htmlToMarkdown, partialMarkdown } from "@/lib/support/editor-markdown";
import { renderMarkdown } from "@/lib/support/markdown";

test("everything the editor offers survives a round trip through stored markdown", () => {
  const source = [
    "# Heading",
    "",
    "## Sub",
    "",
    "### Small",
    "",
    "Text with **bold**, *italic*, `code` and [a link](https://example.com/a_b).",
    "",
    "- one",
    "- two",
    "",
    "1. first",
    "2. second",
    "",
    "```",
    "const a = 1;",
    "```",
  ].join("\n");
  assert.equal(htmlToMarkdown(renderMarkdown(source)), source);
});

test("characters the help renderer treats as plain are not escaped", () => {
  assert.equal(htmlToMarkdown("<p>Plan_a [beta] costs 5 - 10. #1</p>"), "Plan_a [beta] costs 5 - 10. #1");
});

test("what the editor may produce besides: non-breaking spaces, empty paragraphs, a preformatted block, a line break", () => {
  assert.equal(htmlToMarkdown("<p>a&nbsp;b</p><p>&nbsp;</p><pre>x &lt; y\nz</pre>"), "a b\n\n```\nx < y\nz\n```");
  assert.equal(htmlToMarkdown("<p>one<br>two</p>"), "one\ntwo");
  assert.equal(htmlToMarkdown(""), "");
});

test("pasted markup the help center cannot show is reduced to its text", () => {
  assert.equal(
    htmlToMarkdown('<p><img src="x" onerror="y"><span style="color:red">red</span><script>alert(1)</script></p>'),
    "red",
  );
});

test("a draft cut off while being written out shows no stray markdown", () => {
  assert.equal(partialMarkdown("Open **Settings "), "Open **Settings**");
  assert.equal(partialMarkdown("Open **Settings** then "), "Open **Settings** then");
  assert.equal(partialMarkdown("Run `npm "), "Run `npm`");
  assert.equal(partialMarkdown("See [the setup "), "See");
  assert.equal(partialMarkdown("See [setup](https://a.example) now "), "See [setup](https://a.example) now");
  assert.equal(partialMarkdown("Intro\n\n## "), "Intro");
  assert.equal(partialMarkdown("Steps\n\n1. "), "Steps");
  assert.equal(partialMarkdown("Steps **"), "Steps");
});
