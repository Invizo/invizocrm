import { test } from "node:test";
import assert from "node:assert/strict";
import { buildComposePrompt, composeArticle } from "@/lib/support/help-compose";
import type { ModelCall } from "@/lib/ai/model";

test("the writer is told the allowed markdown, not to invent facts, and that the text is data", () => {
  const { system, user } = buildComposePrompt({ instruction: "Explain reconnecting", title: "Reconnect", body: "" });
  assert.match(system, /never invent/i);
  assert.match(system, /no tables/i);
  assert.match(system, /link only when its address is given/i);
  assert.match(user, /<request>\nExplain reconnecting\n<\/request>/);
  assert.ok(!user.includes("<article>"));
  assert.match(
    buildComposePrompt({ instruction: "Shorter", title: "T", body: "Old text" }).user,
    /<article>\nOld text\n<\/article>/,
  );
});

test("a draft comes back trimmed, without a heading repeating the title", async () => {
  const call = (async () => ({
    data: { title: " Reconnect your store ", body: "# Reconnect your store\n\nOpen Settings.\n" },
    usage: { inputTokens: 1, outputTokens: 1 },
    model: "m",
  })) as unknown as ModelCall;
  assert.deepEqual(await composeArticle({ instruction: "x", title: "", body: "" }, call), {
    title: "Reconnect your store",
    body: "Open Settings.",
  });
});
