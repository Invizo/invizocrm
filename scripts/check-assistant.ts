/**
 * Asks the chatbot the fixed set of questions and says which answers are wrong. See docs/assistant-checks.md.
 *   pnpm check:assistant                      with a stand-in for the AI provider: nothing is sent, nothing is paid
 *   pnpm check:assistant --only viewing       questions whose name or topic contains the text
 *   pnpm check:assistant --workspace harbour-homes --limit 5 --price-in 4 --price-out 20 --write
 *                                             with the AI provider saved in that workspace, at US dollars per million tokens
 *
 * The questions are about a made-up agency in the test database. Of the workspace only the provider is read.
 */
import { spawn } from "node:child_process";
import { parseArgs } from "node:util";
import { readyProviders } from "@/lib/ai/providers";
import { closeDb, systemDb } from "@/lib/db";
import type { Order } from "@/tests/assistant/command";
import { testEnvironment } from "./test-database";

const text = { type: "string" } as const;

async function readOrder(): Promise<Order> {
  const { values } = parseArgs({
    options: {
      ...{ workspace: text, provider: text, limit: text, "price-in": text, "price-out": text, only: text },
      write: { type: "boolean" },
    },
  });
  const order: Order = { only: values.only, write: values.write };
  if (order.write && order.only) throw new Error("Only a run of all questions can be written down. Leave out --only or --write.");
  if (!values.workspace) {
    if (order.write) throw new Error("--write needs --workspace: a run with the stand-in says nothing about a real provider.");
    return order;
  }

  const amount = (name: "limit" | "price-in" | "price-out") => {
    const value = Number(values[name]);
    if (!values[name] || !(value > 0)) throw new Error(`Give --${name} in US dollars, for example --${name} 5.`);
    return value;
  };
  const money = { limit: amount("limit"), priceIn: amount("price-in"), priceOut: amount("price-out") };
  const workspace = await systemDb().workspace.findUnique({ where: { slug: values.workspace }, select: { id: true } });
  if (!workspace) throw new Error(`There is no workspace with the short name "${values.workspace}".`);
  const providers = await readyProviders(workspace.id);
  if (!providers.length)
    throw new Error(
      "This workspace has no AI provider yet, or no admin has agreed to sending text to it. See Settings, Assistant.",
    );
  const provider = values.provider ? providers.find(({ name }) => name === values.provider) : providers[0];
  if (!provider) throw new Error(`Choose one of: ${providers.map(({ name }) => name).join(", ")}.`);
  return { ...order, paid: { ...money, provider } };
}

async function main() {
  const order = await readOrder();
  await closeDb();
  const run = spawn(process.execPath, ["--import", "tsx", "tests/assistant/command.ts"], {
    env: await testEnvironment(),
    stdio: ["pipe", "inherit", "inherit"],
  });
  // The key goes through the pipe, so it is in no list of running programs and in no setting.
  run.stdin.end(JSON.stringify(order));
  run.on("exit", (code) => process.exit(code ?? 1));
}

main().catch((error: Error) => {
  console.error(error.message);
  process.exit(1);
});
