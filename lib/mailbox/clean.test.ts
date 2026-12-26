import assert from "node:assert/strict";
import { test } from "node:test";
import { cleanMail, mailPage } from "@/lib/mailbox/clean";

const clean = (html: string, images = false) => cleanMail(html, { images, opens: (host) => `opens ${host}` });

/** What must never be left, whatever it was wrapped in. */
const ACTIVE =
  /<(?:script|iframe|object|embed|form|input|button|svg|math|base|meta|link|style)\b|\son\w+\s*=|javascript:|vbscript:|data:text|srcdoc|expression\(/i;

const HOSTILE = [
  "<script>alert(1)</script><p>Hello there</p>",
  "<p>Hello there</p><img src=x onerror=alert(1)>",
  '<p onclick="alert(1)">Hello there</p>',
  '<a href="javascript:alert(1)">Hello there</a>',
  '<a href="java&#x0A;script:alert(1)">Hello there</a>',
  '<a href=" &#14; javascript:alert(1)">Hello there</a>',
  '<a href="data:text/html,<script>alert(1)</script>">Hello there</a>',
  "<svg onload=alert(1)><animate onbegin=alert(1)></svg><p>Hello there</p>",
  "<svg><style><img src=x onerror=alert(1)></style></svg><p>Hello there</p>",
  "<math><mtext></form><form><mglyph><style></math><img src onerror=alert(1)></style></mglyph></form><p>Hello there</p>",
  '<iframe srcdoc="<script>alert(1)</script>"></iframe><p>Hello there</p>',
  '<form action="https://bad.example"><input name="password"><button>Go</button></form><p>Hello there</p>',
  '<meta http-equiv="refresh" content="0;url=https://bad.example"><p>Hello there</p>',
  '<base href="https://bad.example"><p>Hello there</p>',
  '<link rel="stylesheet" href="https://bad.example/x.css"><p>Hello there</p>',
  "<style>@import url(https://bad.example/x.css)</style><p>Hello there</p>",
  '<object data="https://bad.example/x.swf"></object><embed src="x"><p>Hello there</p>',
  '<p style="width:expression(alert(1))">Hello there</p>',
  '<noscript><p title="</noscript><img src=x onerror=alert(1)>">Hello there</p>',
  "<scr<script>ipt>alert(1)</scr</script>ipt><p>Hello there</p>",
  "<title><img src=x onerror=alert(1)></title><p>Hello there</p>",
];

test("nothing in a hostile email runs, and its text stays readable", () => {
  for (const html of HOSTILE) {
    const { html: left } = clean(html);
    // Text that only looks like code is harmless once its brackets are escaped.
    const tags = (left.match(/<[^>]*>/g) ?? []).join("\n");
    assert.doesNotMatch(tags, ACTIVE, html);
    // An unclosed formula or noscript swallows what follows: safe, and no real email has one.
    if (!/^<(?:math|noscript)>/.test(html)) assert.match(left, /Hello there/, html);
  }
});

test("pictures and styles load nothing from outside until they are allowed", () => {
  const html =
    '<img src="https://track.example/p.gif?id=7"><img srcset="https://track.example/2x.png 2x">' +
    '<table background="https://track.example/b.png"><tr><td style="background:url(https://track.example/c.png)">Hi</td></tr></table>' +
    '<p style="background-image:u\\72l(https://track.example/d.png)">Hi</p><video poster="https://track.example/v.png"></video>';
  const blocked = clean(html);
  assert.doesNotMatch(blocked.html, /track\.example/);
  assert.ok(blocked.blockedImages > 0);
  assert.match(clean(html, true).html, /track\.example\/p\.gif/);
  assert.match(mailPage(blocked.html, false), /default-src 'none'/);
  assert.doesNotMatch(mailPage(blocked.html, false), /img-src[^;"]*https:/);
});

test("a link that says one address and opens another shows the real one", () => {
  assert.match(clean('<a href="https://bad.example/login">https://bank.example</a>').html, /opens bad\.example/);
  assert.match(
    clean('<a href="https://bank.example.bad.example/">www.bank.example</a>').html,
    /opens bank\.example\.bad\.example/,
  );
  assert.doesNotMatch(clean('<a href="https://bank.example/a">bank.example</a>').html, /opens/);
  assert.match(clean('<a href="https://bank.example/a">Read more</a>').html, /rel="[^"]*noopener/);
});
