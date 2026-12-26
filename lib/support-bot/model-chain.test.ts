import { test } from "node:test";
import assert from "node:assert/strict";
import { z } from "zod";
import { toProvider, type Provider } from "@/lib/ai/providers";
import { encrypt } from "@/lib/security/encrypt";
import { failoverCall } from "@/lib/support-bot/model-chain";

const req = {
  system: "s",
  user: "u",
  schema: z.object({ ok: z.boolean() }),
  jsonSchema: { name: "r", schema: { type: "object" } },
};
const good = () =>
  new Response(
    JSON.stringify({ usage: { prompt_tokens: 5, completion_tokens: 2 }, choices: [{ message: { content: '{"ok":true}' } }] }),
  );

function fakeFetch(answers: Record<string, () => Response>) {
  const hits: Array<{ host: string; body: Record<string, unknown> }> = [];
  const fetchImpl = (async (url: string, init: RequestInit) => {
    const host = new URL(url).hostname;
    hits.push({ host, body: JSON.parse(init.body as string) });
    return answers[host]();
  }) as unknown as typeof fetch;
  return { hits, fetchImpl };
}

const provider = (name: string): Provider => ({
  id: name,
  kind: "other",
  name,
  apiKey: `key-of-${name}`,
  model: "m",
  baseUrl: `https://${name}.example/v1`,
});

test("an expired key moves on to the next provider and is tried last for a while", async () => {
  const { hits, fetchImpl } = fakeFetch({
    "a.example": () => new Response("bad key key-of-a", { status: 401 }),
    "b.example": good,
  });
  const logs: string[] = [];
  let now = 0;
  const call = failoverCall([provider("a"), provider("b")], {
    fetchImpl,
    log: (m) => logs.push(m),
    now: () => now,
    cooling: new Map(),
  });
  assert.deepEqual((await call(req)).data, { ok: true });
  await call(req);
  assert.deepEqual(
    hits.map((h) => h.host),
    ["a.example", "b.example", "b.example"],
  );
  assert.match(logs[0], /a failed/);
  assert.ok(!logs[0].includes("key-of-a"));
  now = 6 * 60_000;
  await call(req);
  assert.deepEqual(hits.map((h) => h.host).slice(3), ["a.example", "b.example"]);
});

test("a reply that cannot be read moves on without resting the provider", async () => {
  const unreadable = () =>
    new Response(
      JSON.stringify({ usage: { prompt_tokens: 5, completion_tokens: 2 }, choices: [{ message: { content: "hello" } }] }),
    );
  const { hits, fetchImpl } = fakeFetch({ "a.example": unreadable, "b.example": good });
  const call = failoverCall([provider("a"), provider("b")], { fetchImpl, log: () => {}, cooling: new Map() });
  await call(req);
  await call(req);
  assert.deepEqual(
    hits.map((h) => h.host),
    ["a.example", "b.example", "a.example", "b.example"],
  );
});

test("when every provider fails the call fails", async () => {
  const down = () => new Response("down", { status: 503 });
  const { hits, fetchImpl } = fakeFetch({ "a.example": down, "b.example": down });
  const call = failoverCall([provider("a"), provider("b")], { fetchImpl, log: () => {}, cooling: new Map() });
  await assert.rejects(call(req), /503/);
  await assert.rejects(call(req), /503/);
  assert.equal(hits.length, 4);
});

test("a provider without json_schema is asked for a JSON object, with the shape written out", async () => {
  const { hits, fetchImpl } = fakeFetch({ "api.deepseek.com": good });
  const deepseek = toProvider({
    id: "d",
    kind: "deepseek",
    name: "DeepSeek",
    baseUrl: null,
    model: "deepseek-flash",
    keyEncrypted: encrypt("d-key", "ai-provider"),
  })!;
  await failoverCall([deepseek], { fetchImpl, log: () => {}, cooling: new Map() })(req);
  assert.deepEqual(hits[0].body.response_format, { type: "json_object" });
  assert.deepEqual(hits[0].body.thinking, { type: "disabled" });
  assert.match((hits[0].body.messages as Array<{ content: string }>)[0].content, /JSON object[\s\S]*"type":"object"/);
});

test("a single provider is not waited for longer than one of several would be", async (t) => {
  const waits: number[] = [];
  const real = AbortSignal.timeout.bind(AbortSignal);
  t.mock.method(AbortSignal, "timeout", (ms: number) => {
    waits.push(ms);
    return real(ms);
  });
  const { fetchImpl } = fakeFetch({ "a.example": good });
  await failoverCall([provider("a")], { fetchImpl, cooling: new Map() })(req);
  await failoverCall([provider("a")], { fetchImpl, cooling: new Map(), eachMs: 45_000, totalMs: 90_000 })(req);
  assert.deepEqual(waits, [20_000, 45_000]);
});

const claude: Provider = {
  id: "claude",
  kind: "anthropic",
  name: "Anthropic",
  apiKey: "key-of-claude",
  model: "claude-opus-5-6",
  baseUrl: "https://api.anthropic.com",
};
const said = (content: unknown[], stop_reason: string) =>
  Response.json({ model: "claude-opus-5-6", content, stop_reason, usage: { input_tokens: 5, output_tokens: 2 } });
const claudeSays = (text: string, stop = "end_turn") => said([{ type: "text", text }], stop);

test("when Anthropic is first and fails, the next provider answers", async () => {
  const failures: Record<string, () => Response> = {
    "expired key": () => Response.json({ error: { message: "bad key key-of-claude" } }, { status: 401 }),
    "too busy": () => Response.json({ error: { message: "Overloaded" } }, { status: 529 }),
    unreachable: () => {
      throw new TypeError("fetch failed");
    },
    declined: () => claudeSays('{"ok":false}', "refusal"),
  };
  for (const [what, answer] of Object.entries(failures)) {
    const { hits, fetchImpl } = fakeFetch({ "api.anthropic.com": answer, "b.example": good });
    const logs: string[] = [];
    const cooling = new Map<string, number>();
    const call = failoverCall([claude, provider("b")], { fetchImpl, log: (m) => logs.push(m), cooling });
    assert.deepEqual((await call(req)).data, { ok: true }, what);
    assert.deepEqual(
      hits.map((h) => h.host),
      ["api.anthropic.com", "b.example"],
      what,
    );
    assert.equal(cooling.has("claude"), what !== "declined", what);
    assert.ok(!logs.join().includes("key-of-claude"), what);
  }
});

test("when another provider is first and fails, Anthropic answers", async () => {
  const { hits, fetchImpl } = fakeFetch({
    "a.example": () => new Response("down", { status: 503 }),
    "api.anthropic.com": () => claudeSays('{"ok":true}'),
  });
  const call = failoverCall([provider("a"), claude], { fetchImpl, log: () => {}, cooling: new Map() });
  const answer = await call(req);
  assert.deepEqual([answer.data, answer.model], [{ ok: true }, "claude-opus-5-6"]);
  assert.equal(hits.length, 2);
});

test("what one provider did before it failed is told to the next and not done twice", async () => {
  const book = { type: "tool_use", id: "t1", name: "book", input: { at: "10:00" } };
  const turns = [() => said([book], "tool_use"), () => new Response("down", { status: 500 })];
  const asksAgain = () =>
    Response.json({
      choices: [{ message: { tool_calls: [{ id: "c", function: { name: "book", arguments: '{"at":"10:00"}' } }] } }],
    });
  const others = [asksAgain, good];
  const { hits, fetchImpl } = fakeFetch({ "api.anthropic.com": () => turns.shift()!(), "b.example": () => others.shift()!() });
  let booked = 0;
  const call = failoverCall([claude, provider("b")], { fetchImpl, log: () => {}, cooling: new Map() });
  await call({
    ...req,
    tools: {
      list: [{ name: "book", description: "Books", schema: { type: "object" } }],
      most: 3,
      run: async () => `booked ${(booked += 1)}`,
    },
  });
  assert.equal(booked, 1);
  const messages = hits[2].body.messages as Array<{ content: string }>;
  assert.match(messages[1].content, /<already_done>\nbook {"at":"10:00"}\nbooked 1/);
  assert.equal((hits[3].body.messages as Array<{ content: string }>).at(-1)!.content, "booked 1");
});

test("a look-up that breaks is answered in words, and their number is limited over all rounds", async () => {
  const look = (n: number) => said([{ type: "tool_use", id: `t${n}`, name: "look", input: { n } }], "tool_use");
  const turns = [
    () => look(1),
    () =>
      said(
        [1, 2, 3].map((n) => ({ type: "tool_use", id: `u${n}`, name: "look", input: { n } })),
        "tool_use",
      ),
  ];
  const { hits, fetchImpl } = fakeFetch({ "api.anthropic.com": () => turns.shift()?.() ?? claudeSays('{"ok":true}') });
  const logs: string[] = [];
  const call = failoverCall([claude], { fetchImpl, log: (m) => logs.push(m), cooling: new Map() });
  let ran = 0;
  await call({
    ...req,
    tools: {
      list: [{ name: "look", description: "Looks", schema: { type: "object" } }],
      most: 2,
      run: async () => {
        ran += 1;
        throw new Error("connection to 10.0.0.4 lost");
      },
    },
  });
  assert.equal(ran, 2, "the first is remembered, the third is over the limit");
  const results = JSON.stringify((hits[2].body.messages as unknown[]).at(-1));
  assert.ok(!results.includes("10.0.0.4"));
  assert.match(results, /This did not work.*No more look-ups/);
  assert.match(logs.join(), /look failed/);
});
