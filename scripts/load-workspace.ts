import { createReadStream } from "node:fs";
import { createGunzip } from "node:zlib";
import { closeDb } from "@/lib/db";
import { ensureBuckets } from "@/lib/files/storage";
import { loadWorkspace } from "@/lib/operations/load";

/** Loads the file from Settings, Data into this installation. "-" reads it from standard in. */
async function main() {
  const file = process.argv[2];
  if (!file) throw new Error("Name the file: pnpm workspace:load my-agency.tar.gz");
  await ensureBuckets();
  const source = file === "-" ? process.stdin : createReadStream(file);
  const unzipped = createGunzip();
  source.on("error", (error: Error) => unzipped.destroy(error));
  const { name, counts, newPeople } = await loadWorkspace(source.pipe(unzipped));
  console.log(`Loaded ${name}. The numbers match the export:\n`);
  for (const [kind, count] of Object.entries(counts)) if (count) console.log(`  ${kind}: ${count}`);
  if (newPeople.length)
    console.log(`\nThese people choose a password with "Forgot password" on the sign-in page:\n\n  ${newPeople.join("\n  ")}`);
  console.log("\nSending is paused. When the old installation is off, an admin turns it on under Settings, Health.");
  await closeDb();
}

main().then(
  () => process.exit(0),
  (error: Error) => {
    console.error(`Nothing was loaded. ${error.message}`);
    process.exit(1);
  },
);
