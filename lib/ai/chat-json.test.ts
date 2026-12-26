import { test } from "node:test";
import assert from "node:assert/strict";
import { z } from "zod";
import { chatJson } from "@/lib/ai/chat-json";
import { ModelError } from "@/lib/ai/model";

const schema = z.object({ ok: z.boolean() });
const jsonSchema = {
  name: "t",
  schema: { type: "object", properties: { ok: { type: "boolean" } }, required: ["ok"], additionalProperties: false },
};
const reply = (content: string, usage = { prompt_tokens: 12, completion_tokens: 3 }) =>
  new Response(JSON.stringify({ model: "m-1", usage, choices: [{ message: { content } }] }), { status: 200 });

function stub(responses: Array<Response | Error>) {
  const bodies: Array<Record<string, unknown>> = [];
  const fetchImpl = (async (_url: string, init: RequestInit) => {
    bodies.push(JSON.parse(String(init.body)));
    const next = responses.shift()!;
    if (next instanceof Error) throw next;
    return next;
  }) as typeof fetch;
  return { fetchImpl, bodies };
}
const base = { apiKey: "k", model: "m", system: "s", user: "u", schema, jsonSchema };

test("success with json_schema and usage extraction", async () => {
  const s = stub([reply('{"ok":true}')]);
  const r = await chatJson({ ...base, fetchImpl: s.fetchImpl });
  assert.deepEqual(r, { data: { ok: true }, usage: { inputTokens: 12, outputTokens: 3 }, model: "m-1", format: "json_schema" });
  assert.equal((s.bodies[0].response_format as { type: string }).type, "json_schema");
});

test("HTTP 400 falls back to json_object, then plain", async () => {
  const s = stub([
    new Response("bad format", { status: 400 }),
    new Response("bad", { status: 400 }),
    reply('```json\n{"ok":false}\n```'),
  ]);
  const r = await chatJson({ ...base, fetchImpl: s.fetchImpl });
  assert.equal(r.format, "plain");
  assert.deepEqual(r.data, { ok: false });
  assert.deepEqual(
    s.bodies.map((b) => (b.response_format as { type?: string } | undefined)?.type ?? null),
    ["json_schema", "json_object", null],
  );
});

test("a 400 about temperature retries without it", async () => {
  const s = stub([new Response("temperature is not supported", { status: 400 }), reply('{"ok":true}')]);
  const r = await chatJson({ ...base, temperature: 0.2, fetchImpl: s.fetchImpl });
  assert.equal(r.format, "json_schema");
  assert.equal(s.bodies[1].temperature, undefined);
});

test("timeout error message", async () => {
  const s = stub([Object.assign(new Error("aborted"), { name: "TimeoutError" })]);
  await assert.rejects(chatJson({ ...base, fetchImpl: s.fetchImpl, timeoutMs: 6000 }), /timed out after 6s/);
});

test("invalid JSON and failed validation keep the usage", async () => {
  const bad = stub([reply("not json")]);
  await assert.rejects(
    chatJson({ ...base, fetchImpl: bad.fetchImpl }),
    (e: unknown) => e instanceof ModelError && /invalid JSON/.test(e.message) && e.usage.inputTokens === 12,
  );
  const wrong = stub([reply('{"ok":"yes"}')]);
  await assert.rejects(chatJson({ ...base, fetchImpl: wrong.fetchImpl }), /failed validation/);
});

test("another provider's base URL is used", async () => {
  const seen: Array<{ url: string; headers: Record<string, string> }> = [];
  const fetchImpl = (async (url: string, init: RequestInit) => {
    seen.push({ url, headers: init.headers as Record<string, string> });
    return new Response(JSON.stringify({ choices: [{ message: { content: '{"ok":true}' } }] }));
  }) as unknown as typeof fetch;
  const call = (baseUrl?: string) =>
    chatJson({
      apiKey: "k",
      model: "m",
      baseUrl,
      system: "s",
      user: "u",
      schema: z.object({ ok: z.boolean() }),
      jsonSchema: { name: "r", schema: {} },
      fetchImpl,
    });
  await call("https://other.example/v1/");
  await call();
  assert.equal(seen[0].url, "https://other.example/v1/chat/completions");
  assert.equal(seen[1].url, "https://api.openai.com/v1/chat/completions");
});

test("the model may look something up first, with the answer still in the schema", async () => {
  const asksFor = (id: string, args: string) =>
    new Response(
      JSON.stringify({
        usage: { prompt_tokens: 10, completion_tokens: 1 },
        choices: [
          { message: { content: null, tool_calls: [{ id, type: "function", function: { name: "look", arguments: args } }] } },
        ],
      }),
    );
  const s = stub([asksFor("c1", '{"place":"Ribeira"}'), asksFor("c2", "not json"), reply('{"ok":true}')]);
  const asked: unknown[] = [];
  const r = await chatJson({
    ...base,
    fetchImpl: s.fetchImpl,
    tools: {
      list: [{ name: "look", description: "Looks", schema: { type: "object" } }],
      most: 2,
      run: async (_name, input) => `found ${asked.push(input)}`,
    },
  });
  assert.deepEqual(r.data, { ok: true });
  assert.deepEqual(r.usage, { inputTokens: 32, outputTokens: 5 }, "every request of the answer counts");
  assert.deepEqual(asked, [{ place: "Ribeira" }, "not json"]);
  const last = s.bodies[2] as { messages: Array<Record<string, unknown>>; tool_choice?: string };
  assert.deepEqual(
    last.messages.map((m) => m.role),
    ["system", "user", "assistant", "tool", "assistant", "tool"],
  );
  assert.deepEqual(last.messages[3], { role: "tool", tool_call_id: "c1", content: "found 1" });
  assert.equal(s.bodies[1].tool_choice, undefined);
  assert.equal(last.tool_choice, "none", "after the allowed number of look-ups it has to answer");
});
