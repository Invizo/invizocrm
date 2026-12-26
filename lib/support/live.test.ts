import assert from "node:assert/strict";
import { afterEach, beforeEach, describe, it } from "node:test";
import {
  MAX_STREAMS,
  openStream,
  openStreams,
  workspaceChannel,
  publishChange,
  publishTicketChange,
  setTransportForTests,
  ticketChannel,
  type Transport,
} from "@/lib/support/live";

/** A Redis stand-in: whatever is published to a channel someone subscribed to comes back through the handler. */
function fakeTransport() {
  const subscribed = new Set<string>();
  let handler: (channel: string, message: string) => void = () => undefined;
  const published: string[] = [];
  const transport: Transport = {
    publish: async (channel, message) => {
      published.push(channel);
      if (subscribed.has(channel)) queueMicrotask(() => handler(channel, message));
    },
    subscribe: async (channel) => void subscribed.add(channel),
    unsubscribe: async (channel) => void subscribed.delete(channel),
    onMessage: (h) => {
      handler = h;
    },
  };
  return { transport, subscribed, published };
}

async function readUntil(res: Response, text: string, ms = 1000) {
  const reader = res.body!.getReader();
  const decoder = new TextDecoder();
  let seen = "";
  const deadline = Date.now() + ms;
  while (!seen.includes(text) && Date.now() < deadline) {
    const chunk = await Promise.race([
      reader.read(),
      new Promise<{ done: true; value?: undefined }>((r) => setTimeout(() => r({ done: true }), 200)),
    ]);
    if (chunk.done) break;
    seen += decoder.decode(chunk.value);
  }
  reader.releaseLock();
  return seen;
}

describe("live updates", () => {
  let fake: ReturnType<typeof fakeTransport>;
  beforeEach(() => {
    fake = fakeTransport();
    setTransportForTests(fake.transport);
  });
  afterEach(() => setTransportForTests(null));

  it("says hello, then passes on a change signal without any data", async () => {
    const abort = new AbortController();
    const res = openStream({ channels: [workspaceChannel("org1")], signal: abort.signal });
    assert.equal(res.status, 200);
    assert.match(res.headers.get("content-type") ?? "", /text\/event-stream/);
    assert.equal(res.headers.get("cache-control"), "no-store, no-transform");
    const reader = res.body!.getReader();
    const first = new TextDecoder().decode((await reader.read()).value);
    assert.match(first, /"t":"hello"/);
    publishChange(workspaceChannel("org1"));
    const next = new TextDecoder().decode((await reader.read()).value);
    assert.equal(next, 'data: {"t":"changed"}\n\n');
    abort.abort();
  });

  it("does not deliver another workspace's changes", async () => {
    const abort = new AbortController();
    const res = openStream({ channels: [workspaceChannel("org1")], signal: abort.signal });
    publishTicketChange("org2", "t9");
    const seen = await readUntil(res, '"changed"', 400);
    assert.doesNotMatch(seen, /changed/);
    abort.abort();
  });

  it("turns a burst of changes into one signal", async () => {
    const abort = new AbortController();
    const res = openStream({ channels: [ticketChannel("t1")], signal: abort.signal });
    for (let i = 0; i < 5; i += 1) publishChange(ticketChannel("t1"));
    const seen = await readUntil(res, '"changed"', 600);
    assert.equal(seen.split('"changed"').length - 1, 1);
    abort.abort();
  });

  it("sends a heartbeat and ends at its maximum age", async () => {
    const res = openStream({
      channels: [workspaceChannel("o")],
      signal: new AbortController().signal,
      heartbeatMs: 30,
      maxMs: 200,
    });
    const seen = await readUntil(res, '"hb"', 500);
    assert.match(seen, /"t":"hb"/);
    await new Promise((r) => setTimeout(r, 300));
    assert.equal(openStreams(), 0);
  });

  it("unsubscribes and frees its slot when the client leaves", async () => {
    const abort = new AbortController();
    openStream({ channels: [workspaceChannel("gone")], signal: abort.signal });
    assert.equal(openStreams(), 1);
    assert.ok(fake.subscribed.has(workspaceChannel("gone")));
    abort.abort();
    await new Promise((r) => setTimeout(r, 20));
    assert.equal(openStreams(), 0);
    assert.ok(!fake.subscribed.has(workspaceChannel("gone")));
  });

  it("answers 503 when live updates are off", () => {
    setTransportForTests(null);
    const res = openStream({ channels: [workspaceChannel("o")], signal: new AbortController().signal });
    assert.equal(res.status, 503);
  });

  it("answers 503 when this process holds too many streams", async () => {
    const aborts: AbortController[] = [];
    for (let i = 0; i < MAX_STREAMS; i += 1) {
      const a = new AbortController();
      aborts.push(a);
      openStream({ channels: [workspaceChannel("cap")], signal: a.signal });
    }
    assert.equal(openStream({ channels: [workspaceChannel("cap")], signal: new AbortController().signal }).status, 503);
    for (const a of aborts) a.abort();
    await new Promise((r) => setTimeout(r, 50));
    assert.equal(openStreams(), 0);
  });

  it("never throws when publishing fails", () => {
    setTransportForTests({ ...fake.transport, publish: () => Promise.reject(new Error("redis is down")) });
    assert.doesNotThrow(() => publishChange(workspaceChannel("o")));
  });
});
