/** The part of `pnpm check:assistant` that runs in the test database. It reads its order from the standard input. */
import { readFile, writeFile } from "node:fs/promises";
import { text } from "node:stream/consumers";
import type { Provider } from "@/lib/ai/providers";
import { closeDb } from "@/lib/db";
import { closeQueue } from "@/lib/queue/jobs";
import { closeRateLimit } from "@/lib/security/rate-limit";
import { failoverCall } from "@/lib/support-bot/model-chain";
import { questions } from "@/tests/assistant/questions";
import { costOf, mayGoOn, report } from "@/tests/assistant/report";
import { runQuestions } from "@/tests/assistant/run";
import { openWorld } from "@/tests/assistant/world";

export type Prices = { priceIn: number; priceOut: number };
export type Order = { only?: string; write?: boolean; paid?: Prices & { limit: number; provider: Provider } };

const RESULTS = "docs/assistant-checks.md";

async function main() {
  const { only, write, paid } = JSON.parse(await text(process.stdin)) as Order;
  // Some providers quote the key back in an error.
  const hidden = (words: string) => (paid ? words.split(paid.provider.apiKey).join("***") : words);
  const world = await openWorld();
  try {
    const list = questions(world).filter(({ id, topic }) => !only || id.includes(only) || topic.includes(only));
    if (!list.length) throw new Error(`No question has "${only}" in its name or topic.`);
    const label = paid ? `${paid.provider.name}, ${paid.provider.model}` : "the stand-in";
    console.log(`${list.length} questions with ${label}${paid ? `, at most $${paid.limit}` : ""}`);

    const results = await runQuestions(world, list, {
      call: paid && failoverCall([paid.provider]),
      goOn: (done) => !paid || mayGoOn(done, paid),
      onResult: ({ question, problems, seen }) => {
        console.log(`${problems.length ? "WRONG" : "ok   "} ${question.id}`);
        if (problems.length) {
          const said = `      It said: ${seen.text.replace(/\s+/g, " ")}`;
          console.log(hidden([...problems.map((problem) => `      ${problem}`), said].join("\n")));
        }
      },
    });
    const wrong = results.filter(({ problems }) => problems.length);
    console.log(`\n${results.length - wrong.length} of ${results.length} right`);
    if (results.length < list.length) console.log(`Stopped early: ${list.length - results.length} questions were not asked.`);
    if (paid) console.log(`About $${costOf(results, paid).toFixed(2)} spent, by the prices given.`);
    if (write && paid) {
      const day = new Date().toISOString().slice(0, 10);
      const words = hidden(report({ day, model: label, asked: list.length, results, prices: paid }));
      await writeFile(RESULTS, `${(await readFile(RESULTS, "utf8")).trimEnd()}\n\n${words}\n`);
      console.log(`Written to ${RESULTS}.`);
    }
    process.exitCode = wrong.length || results.length < list.length ? 1 : 0;
  } finally {
    await world.close();
    await Promise.all([closeQueue(), closeRateLimit()]);
    await closeDb();
  }
}

main().catch((error: Error) => {
  console.error(error.message);
  process.exit(1);
});
