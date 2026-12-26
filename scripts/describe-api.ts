/**
 * The description of the API as a file.
 *   pnpm api:describe            fails when docs/openapi.json is out of date
 *   pnpm api:describe --write    writes it
 */
import { readFileSync, writeFileSync } from "node:fs";
import { describeApi } from "@/lib/api/describe";

const FILE = "docs/openapi.json";
const made = `${JSON.stringify(describeApi("https://crm.example.com"), null, 2)}\n`;
if (process.argv.includes("--write")) {
  writeFileSync(FILE, made);
  console.log(`Wrote ${FILE}.`);
} else if (readFileSync(FILE, "utf8") !== made) {
  console.error(`${FILE} is out of date. Run: pnpm api:describe --write`);
  process.exit(1);
} else console.log(`${FILE} is up to date.`);
