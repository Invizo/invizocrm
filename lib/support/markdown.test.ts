import { test } from "node:test";
import assert from "node:assert/strict";
import { plainText, renderMarkdown, slugify } from "@/lib/support/markdown";

test("raw HTML and script tags are escaped, not rendered", () => {
  const html = renderMarkdown("Hello <script>alert(1)</script> <img src=x onerror=alert(1)>");
  assert.ok(!html.includes("<script"));
  assert.ok(!html.includes("<img"));
  assert.match(html, /&lt;script&gt;/);
});

test("links keep safe schemes only", () => {
  assert.match(renderMarkdown("[docs](https://example.com/a?b=1&c=2)"), /<a href="https:\/\/example.com\/a\?b=1&amp;c=2"/);
  assert.equal(renderMarkdown("[x](javascript:alert)"), "<p>x</p>");
  assert.equal(renderMarkdown("[x](//evil.com)"), "<p>x</p>");
});

test("headings start at h2, lists group, code blocks stay literal", () => {
  const html = renderMarkdown("# Title\n\n- one\n- two\n\n1. a\n2. b\n\n```\n<b>x</b>\n```");
  assert.match(html, /<h2>Title<\/h2>/);
  assert.match(html, /<ul><li>one<\/li><li>two<\/li><\/ul>/);
  assert.match(html, /<ol><li>a<\/li><li>b<\/li><\/ol>/);
  assert.match(html, /<pre><code>&lt;b&gt;x&lt;\/b&gt;<\/code><\/pre>/);
});

test("plainText strips markup and truncates; slugify is url safe", () => {
  assert.equal(plainText("# Hi\n**bold** [link](https://x.y)"), "Hi bold link");
  assert.ok(plainText("word ".repeat(100), 40).length <= 40);
  assert.equal(slugify("  How do I reinstall the website? "), "how-do-i-reinstall-the-website");
});
