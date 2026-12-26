import type { Prices } from "@/tests/assistant/command";
import { TOPICS, type Topic } from "@/tests/assistant/questions";
import type { Result } from "@/tests/assistant/run";

type Used = Pick<Result, "usage">;
/** What the answers cost in US dollars, at prices per million tokens. */
export const costOf = (results: Used[], { priceIn, priceOut }: Prices) =>
  results.reduce((sum, { usage }) => sum + (usage.inputTokens * priceIn + usage.outputTokens * priceOut) / 1_000_000, 0);

const FAILURES = 3;
const modelFailed = ({ seen }: Result) => seen.errors.some((error) => error.startsWith("the model failed"));

/** No further question when one as dear as the dearest so far could pass the limit, or when the provider keeps failing. */
export function mayGoOn(done: Result[], order: Prices & { limit: number }): boolean {
  if (done.length >= FAILURES && done.slice(-FAILURES).every(modelFailed)) return false;
  const dearest = Math.max(0, ...done.map((result) => costOf([result], order)));
  return costOf(done, order) + dearest <= order.limit;
}

type Run = { day: string; model: string; asked: number; results: Result[]; prices: Prices };

/** One run in Markdown, for docs/assistant-checks.md. */
export function report({ day, model, asked, results, prices }: Run): string {
  const wrong = results.filter(({ problems }) => problems.length);
  const lines = (Object.keys(TOPICS) as Topic[]).flatMap((topic) => {
    const some = results.filter(({ question }) => question.topic === topic);
    const right = some.filter(({ problems }) => !problems.length).length;
    return some.length ? [`| ${TOPICS[topic]} | ${right} of ${some.length} |`] : [];
  });
  return [
    `### ${day}: ${model}`,
    `${results.length - wrong.length} of ${results.length} answers right, about $${costOf(results, prices).toFixed(2)}.` +
      (results.length < asked ? ` The run stopped early: ${asked - results.length} questions were not asked.` : ""),
    ["| Topic | Right |", "| --- | --- |", ...lines].join("\n"),
    ...(wrong.length ? [wrong.map(({ question, problems }) => `- \`${question.id}\`: ${problems.join("; ")}`).join("\n")] : []),
  ].join("\n\n");
}
