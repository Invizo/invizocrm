import { test } from "node:test";
import assert from "node:assert/strict";
import { capped, readForm, readJson, readNotice } from "@/lib/http/body";
import { ApiError } from "@/lib/http/errors";

const tooLarge = (error: unknown) => error instanceof ApiError && error.status === 413;

/** Sends in pieces without a length, as someone who hides the size would. */
function pieces(count: number, size: number) {
  let sent = 0;
  const body = new ReadableStream<Uint8Array>({
    pull(controller) {
      if (sent++ < count) controller.enqueue(new Uint8Array(size).fill(32));
      else controller.close();
    },
  });
  const request = new Request("https://crm.example/api", { method: "POST", body, duplex: "half" } as RequestInit);
  return { request, sent: () => sent };
}

test("a normal body is read as before", async () => {
  const json = new Request("https://crm.example/api", { method: "POST", body: JSON.stringify({ name: "Ana" }) });
  assert.deepEqual(await readJson(json), { name: "Ana" });
  const form = new FormData();
  form.set("file", new File(["hello"], "a.txt"));
  const sent = await readForm(new Request("https://crm.example/api", { method: "POST", body: form }), 10_000);
  assert.equal(await (sent.get("file") as File).text(), "hello");
  await assert.rejects(() => readJson(new Request("https://crm.example/api", { method: "POST" })), SyntaxError);
});

test("a body over the limit is refused, by its announced length or while it arrives", async () => {
  const announced = new Request("https://crm.example/api", { method: "POST", body: "{}", headers: { "content-length": "5000" } });
  assert.throws(() => capped(announced, 1_000), tooLarge);
  const hidden = pieces(1_000, 1_000);
  await assert.rejects(() => readJson(hidden.request, 10_000), tooLarge);
  assert.ok(hidden.sent() < 20, "reading stops at the limit");
});

test("a notice without a stated length is cut off at the limit, and a broken form is refused", async () => {
  let sent = 0;
  const endless = new ReadableStream<Uint8Array>({
    pull(controller) {
      sent += 1024;
      controller.enqueue(new Uint8Array(1024));
    },
  });
  const request = new Request("http://localhost/", { method: "POST", body: endless, duplex: "half" } as RequestInit);
  assert.equal(await readNotice(request, 10_000), null);
  assert.ok(sent < 200_000, `${sent} bytes were read`);
  assert.equal(await readNotice(new Request("http://localhost/", { method: "POST", body: "short" }), 10), "short");
  await assert.rejects(
    readForm(new Request("http://localhost/", { method: "POST", body: "{}" }), 1000),
    (error: { status?: number }) => error.status === 400,
  );
});
