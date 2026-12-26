// Bundles the embed script into the CRM's public folder and fails if it outgrows its size budget.
import { build } from "esbuild";
import { gzipSync } from "node:zlib";
import { readFileSync } from "node:fs";

const OUT = new URL("../../public/support-widget.js", import.meta.url).pathname;
const BUDGET_GZIP_BYTES = 3.25 * 1024;

await build({
  entryPoints: [new URL("./src/widget.js", import.meta.url).pathname],
  outfile: OUT,
  bundle: true,
  minify: true,
  target: "es2017",
  legalComments: "none",
});
const size = gzipSync(readFileSync(OUT)).length;
console.log(`support-widget.js: ${size} bytes gzipped (budget ${BUDGET_GZIP_BYTES})`);
if (size > BUDGET_GZIP_BYTES) {
  console.error("The widget script is over its size budget.");
  process.exit(1);
}
