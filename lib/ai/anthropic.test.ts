import { test } from "node:test";
import assert from "node:assert/strict";
import { z } from "zod";
import { askAnthropic } from "@/lib/ai/anthropic";
import { ModelError } from "@/lib/ai/model";

type Sent = { url: string; headers: Headers; body: Record<string, unknown> };

const message = (content: unknown[], stop_reason = "end_turn") =>
  Response.json({
    id: "msg_1",
    type: "message",
    role: "assistant",
    model: "claude-opus-5-6",
    content,
    stop_reason,
    usage: { input_tokens: 10, output_tokens: 4 },
  });
const text = (value: string) => [{ type: "text", text: value }];
const refused = (status: number, type: string, words: string) =>
  Response.json({ type: "error", error: { type, message: words } }, { status });

function stub(...answers: Array<Response | Error>) {
  const sent: Sent[] = [];
  const fetchImpl = (async (url: string, init: RequestInit) => {
    sent.push({ url: String(url), headers: new Headers(init.headers), body: JSON.parse(String(init.body)) });
    const next = answers.shift()!;
    if (next instanceof Error) throw next;
    return next;
  }) as typeof fetch;
  return { sent, fetchImpl };
}

const base = {
  apiKey: "ant-key",
  model: "claude-opus-5-6",
  system: "s",
  user: "u",
  schema: z.object({ ok: z.boolean() }),
  jsonSchema: {
    name: "r",
    schema: { type: "object", properties: { ok: { type: "boolean" } }, required: ["ok"], additionalProperties: false },
  },
  timeoutMs: 5_000,
};

test("the question goes out with the workspace's key and only what the models accept", async () => {
  const { sent, fetchImpl } = stub(message([{ type: "thinking", thinking: "", signature: "x" }, ...text('{"ok":true}')]));
  const answer = await askAnthropic({ ...base, fetchImpl });
  assert.deepEqual(answer, { data: { ok: true }, usage: { inputTokens: 10, outputTokens: 4 }, model: "claude-opus-5-6" });
  assert.equal(sent[0].url, "https://api.anthropic.com/v1/messages");
  assert.equal(sent[0].headers.get("authorization"), "Bearer ant-key");
  const { output_config, ...rest } = sent[0].body as {
    output_config: { effort: string; format: { type: string; schema: object } };
  };
  assert.equal(output_config.effort, "low");
  assert.equal(output_config.format.type, "json_schema");
  assert.deepEqual(output_config.format.schema, base.jsonSchema.schema);
  for (const field of ["temperature", "top_p", "thinking", "tools", "tool_choice"]) assert.ok(!(field in rest), field);
});

test("look-ups are answered in one message and the model's own turn goes back unchanged", async () => {
  const turn = [
    { type: "thinking", thinking: "", signature: "signed" },
    { type: "tool_use", id: "t1", name: "look", input: { place: "Ribeira" } },
    { type: "tool_use", id: "t2", name: "look", input: { place: "Foz" } },
  ];
  const { sent, fetchImpl } = stub(message(turn, "tool_use"), message(text('{"ok":true}')));
  const answer = await askAnthropic({
    ...base,
    fetchImpl,
    tools: {
      list: [{ name: "look", description: "Looks", schema: { type: "object", properties: {} } }],
      most: 1,
      run: async (_name, input) => `homes in ${(input as { place: string }).place}`,
    },
  });
  assert.deepEqual(answer.usage, { inputTokens: 20, outputTokens: 8 });
  assert.deepEqual(sent[0].body.tool_choice, { type: "auto" });
  assert.deepEqual(sent[1].body.tool_choice, { type: "none" });
  const messages = sent[1].body.messages as Array<{ role: string; content: unknown }>;
  assert.equal(messages.length, 3);
  assert.deepEqual(messages[1], { role: "assistant", content: turn });
  assert.deepEqual(messages[2].content, [
    { type: "tool_result", tool_use_id: "t1", content: "homes in Ribeira" },
    { type: "tool_result", tool_use_id: "t2", content: "homes in Foz" },
  ]);
});

test("a declined or cut off reply is a failure, whatever text came with it", async () => {
  for (const reason of ["refusal", "max_tokens", "schema_enforcement_failed"]) {
    const { fetchImpl } = stub(message(text('{"ok":true}'), reason));
    await assert.rejects(askAnthropic({ ...base, fetchImpl }), (error: ModelError) => {
      assert.match(error.message, new RegExp(reason));
      assert.equal(error.usage.inputTokens, 10);
      return true;
    });
  }
});

test("errors say what happened, and none is tried again here", async () => {
  const cases: Array<[Response | Error, Partial<ModelError>]> = [
    [refused(401, "authentication_error", "invalid x-api-key"), { status: 401, unreachable: false }],
    [refused(529, "overloaded_error", "Overloaded"), { status: 529, unreachable: false }],
    [new TypeError("fetch failed"), { status: undefined, unreachable: true }],
  ];
  for (const [answer, expected] of cases) {
    const { sent, fetchImpl } = stub(answer);
    await assert.rejects(askAnthropic({ ...base, fetchImpl }), (error: ModelError) => {
      assert.ok(error instanceof ModelError);
      assert.equal(error.status, expected.status);
      assert.equal(error.unreachable, expected.unreachable);
      return true;
    });
    assert.equal(sent.length, 1);
  }
});

test("a slow provider is given up after the time limit", async () => {
  const fetchImpl = ((_url: string, init: RequestInit) =>
    new Promise((_resolve, reject) => {
      init.signal!.addEventListener("abort", () => reject(new DOMException("Aborted", "AbortError")));
    })) as typeof fetch;
  await assert.rejects(askAnthropic({ ...base, timeoutMs: 1_000, fetchImpl }), /timed out after 1s/);
});

test("an older model without effort settings is asked again without them", async () => {
  const { sent, fetchImpl } = stub(
    refused(400, "invalid_request_error", "This model does not support the effort parameter."),
    message(text('{"ok":true}')),
  );
  assert.deepEqual((await askAnthropic({ ...base, fetchImpl })).data, { ok: true });
  assert.ok(!("effort" in (sent[1].body.output_config as object)));
});
