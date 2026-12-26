import { test } from "node:test";
import assert from "node:assert/strict";
import {
  assertSafeOutboundUrl,
  isBlockedAddress,
  isSlackWebhookUrl,
  OutboundUrlError,
  type LookupFn,
} from "@/lib/security/outbound-url";

const resolvesTo =
  (...addresses: string[]): LookupFn =>
  async () =>
    addresses.map((address) => ({ address, family: address.includes(":") ? 6 : 4 }));

async function code(url: string, lookup: LookupFn = resolvesTo("93.184.216.34")) {
  try {
    await assertSafeOutboundUrl(url, { lookup });
    return "ok";
  } catch (error) {
    assert.ok(error instanceof OutboundUrlError);
    return error.code;
  }
}

test("blocked IPv4 and IPv6 ranges", () => {
  for (const ip of [
    "127.0.0.1",
    "10.0.0.5",
    "172.16.0.1",
    "172.31.255.255",
    "192.168.1.1",
    "100.64.0.1",
    "169.254.169.254",
    "0.0.0.0",
    "224.0.0.1",
    "::1",
    "::",
    "fc00::1",
    "fd12:3456::1",
    "fe80::1",
    "ff02::1",
    "::ffff:10.0.0.5",
    "::ffff:a00:5",
    "::ffff:127.0.0.1",
    "64:ff9b::a00:5",
    "64:ff9b:1::a00:5",
    "::7f00:1",
    "2001::1",
    "fec0::1",
  ]) {
    assert.equal(isBlockedAddress(ip), true, ip);
  }
  for (const ip of ["93.184.216.34", "172.32.0.1", "100.128.0.1", "2606:4700::6810:84e5", "::ffff:93.184.216.34"]) {
    assert.equal(isBlockedAddress(ip), false, ip);
  }
});

test("URL rules", async () => {
  assert.equal(await code("https://hooks.example.com/x"), "ok");
  assert.equal(await code("http://hooks.example.com/x"), "not_https");
  assert.equal(await code("https://user:pw@hooks.example.com/x"), "credentials");
  assert.equal(await code("not a url"), "invalid_url");
  assert.equal(await code("https://10.0.0.5/hook"), "blocked_address");
  assert.equal(await code("https://[::ffff:10.0.0.5]/hook"), "blocked_address");
  assert.equal(await code("https://localhost/hook"), "blocked_host");
  assert.equal(await code("https://metadata.google.internal/x"), "blocked_host");
  assert.equal(await code("https://hooks.example.com/x", resolvesTo("10.0.0.5")), "blocked_address");
  // Every record counts: one private address among public ones is enough to block.
  assert.equal(await code("https://hooks.example.com/x", resolvesTo("93.184.216.34", "192.168.0.10")), "blocked_address");
  assert.equal(await code("https://hooks.example.com/x", resolvesTo("::ffff:192.168.0.10")), "blocked_address");
  assert.equal(
    await code("https://hooks.example.com/x", async () => {
      throw new Error("ENOTFOUND");
    }),
    "unresolvable",
  );
});

test("Slack incoming-webhook URLs only", () => {
  assert.equal(isSlackWebhookUrl("https://hooks.slack.com/services/T000/B000/XXXX"), true);
  assert.equal(isSlackWebhookUrl("https://hooks.slack.com.evil.com/services/T000/B000/XXXX"), false);
  assert.equal(isSlackWebhookUrl("https://example.com/services/T000"), false);
  assert.equal(isSlackWebhookUrl("http://hooks.slack.com/services/T000/B000/XXXX"), false);
});
