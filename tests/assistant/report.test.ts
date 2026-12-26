import { test } from "node:test";
import assert from "node:assert/strict";
import { costOf, mayGoOn, report } from "@/tests/assistant/report";
import type { Result } from "@/tests/assistant/run";

const prices = { priceIn: 4, priceOut: 20 };
/** 100,000 tokens in and 5,000 out cost half a dollar at these prices. */
const result = (id: string, problems: string[] = [], errors: string[] = []) =>
  ({
    question: { id, topic: "home", ask: [], ends: ["answer"], model: [] },
    ...{ problems, seen: { errors }, usage: { inputTokens: 100_000, outputTokens: 5_000 }, ms: 1 },
  }) as unknown as Result;

test("a run stops before the next question could pass the limit", () => {
  const three = [result("a"), result("b"), result("c")];
  assert.equal(costOf(three, prices), 1.5);
  assert.equal(mayGoOn([], { ...prices, limit: 1 }), true);
  assert.equal(mayGoOn(three, { ...prices, limit: 2 }), true);
  assert.equal(mayGoOn(three, { ...prices, limit: 1.99 }), false);
});

test("a run stops when the provider fails three times in a row", () => {
  const failed = result("x", ["the model failed: 401"], ["the model failed: 401"]);
  assert.equal(mayGoOn([failed, failed], { ...prices, limit: 100 }), true);
  assert.equal(mayGoOn([failed, failed, failed], { ...prices, limit: 100 }), false);
  assert.equal(mayGoOn([failed, result("a"), failed, failed], { ...prices, limit: 100 }), true);
});

test("the report counts by topic, names what is wrong and says when the run stopped early", () => {
  const results = [result("rent"), result("deposit", ["does not say 1400"])];
  const words = report({ day: "2027-01-04", model: "Anthropic, some-model", asked: 3, results, prices });
  assert.match(words, /^### 2027-01-04: Anthropic, some-model\n/);
  assert.match(words, /1 of 2 answers right, about \$1\.00\. The run stopped early: 1 questions were not asked\./);
  assert.match(words, /\| Questions about one home \| 1 of 2 \|/);
  assert.match(words, /- `deposit`: does not say 1400/);
  assert.doesNotMatch(words, /Viewings/);
});
