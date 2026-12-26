import { checkDatabaseVersion } from "@/lib/db/version";
import { closeNetwork } from "@/lib/demo/closed";
import { checkDemoDatabase } from "@/lib/demo/database";
import { guardServer } from "@/lib/demo/gate";
import { settings } from "@/lib/settings/env";

/** Stops the server with a readable reason instead of letting every page fail later. */
export async function startChecks(): Promise<void> {
  try {
    const { DEMO_MODE } = settings();
    if (DEMO_MODE) closeNetwork();
    await checkDatabaseVersion();
    await checkDemoDatabase();
    if (DEMO_MODE) guardServer();
  } catch (error) {
    console.error((error as Error).message);
    process.exit(1);
  }
}
