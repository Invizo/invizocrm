import { test } from "node:test";
import assert from "node:assert/strict";
import type { AddressInfo } from "node:net";

test("the public chat runtime serves only the widget API and never forwards cookies", async () => {
  const { server } = await import("../../apps/chat/server");
  await new Promise<void>((resolve) => server.listen(0, resolve));
  const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  try {
    assert.equal(await (await fetch(`${base}/health`)).text(), "ok");
    assert.equal((await fetch(`${base}/dashboard`)).status, 404, "CRM pages are not served here");
    assert.equal(
      (await fetch(`${base}/api/support/inbound/email`, { method: "POST" })).status,
      404,
      "CRM APIs are not served here",
    );
    const preflight = await fetch(`${base}/api/support-widget/wk_x/session`, {
      method: "OPTIONS",
      headers: { origin: "https://site.example" },
    });
    assert.equal(preflight.status, 204);
    assert.equal(preflight.headers.get("access-control-allow-origin"), "https://site.example");
    const bad = await fetch(`${base}/api/support-widget/wk_x/messages`, {
      method: "GET",
      headers: { cookie: "next-auth.session-token=abc" },
    });
    assert.equal(bad.status, 401, "a cookie is not credentials; only a conversation token is");
  } finally {
    server.close();
  }
});
