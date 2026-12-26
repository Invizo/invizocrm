/**
 * Runs the tests against a real PostgreSQL database that is only used for tests.
 *   pnpm test                    all tests
 *   pnpm test lib/records        files whose path contains the text
 */
import { spawn } from "node:child_process";
import { globSync } from "node:fs";
import { testEnvironment } from "./test-database";

async function main() {
  const env = await testEnvironment();
  const wanted = process.argv.slice(2);
  const files = ["lib", "apps", "scripts", "components", "tests"]
    .flatMap((folder) => globSync(`${folder}/**/*.test.{ts,tsx}`))
    .filter((file) => !file.includes("node_modules"))
    .filter((file) => wanted.length === 0 || wanted.some((part) => file.includes(part)))
    .sort();
  if (files.length === 0) throw new Error("No test files match.");
  const run = spawn(
    process.execPath,
    ["--import", "tsx", "--test", "--test-concurrency=4", `--test-reporter=${process.env.TEST_REPORTER ?? "dot"}`, ...files],
    { env, stdio: "inherit" },
  );
  run.on("exit", (code) => process.exit(code ?? 1));
}

main().catch((error: Error) => {
  console.error(error.message);
  process.exit(1);
});
