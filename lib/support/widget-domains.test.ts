import assert from "node:assert/strict";
import { test } from "node:test";
import { domainsError, hostFromAddress, isDomain, parseDomains } from "@/lib/support/widget-domains";
import { widgetSettingsSchema } from "@/lib/support/widget";

test("a pasted address becomes its host", () => {
  assert.equal(hostFromAddress("http://localhost:3000/"), "localhost");
  assert.equal(hostFromAddress(" https://Website.Acme.com/pricing?ref=1#top "), "website.acme.com");
  assert.equal(hostFromAddress("//acme.com."), "acme.com");
  assert.equal(hostFromAddress("*.acme.com"), "*.acme.com");
});

test("text that is no host stays refused and is named", () => {
  for (const bad of ["https://", "a_b.com", "me@acme.example", "*acme.com", "ab"])
    assert.equal(isDomain(hostFromAddress(bad)), false, bad);
  assert.equal(
    domainsError(parseDomains("acme.com\na_b.com")),
    "Not a host name: a_b.com. Use a host like example.com or *.example.com.",
  );
  assert.equal(domainsError(parseDomains("acme.com")), null);
});

test("the list drops repeats and is limited", () => {
  assert.deepEqual(parseDomains("https://acme.com/a, acme.com\n\nlocalhost:3000"), ["acme.com", "localhost"]);
  assert.equal(domainsError(Array.from({ length: 21 }, (_, i) => `a${i}.com`)), "Allow at most 20 domains.");
});

test("the server reads an address the same way as the form", () => {
  const domains = widgetSettingsSchema.shape.allowedDomains;
  assert.deepEqual(domains.parse(["http://localhost:3000/", "localhost"]), ["localhost"]);
  assert.equal(domains.safeParse(["not a host"]).success, false);
});
