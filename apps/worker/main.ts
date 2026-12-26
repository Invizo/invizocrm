import { handlers } from "./handlers";
import { startWorker } from "./run";
import { closeDb } from "@/lib/db";
import { checkDatabaseVersion } from "@/lib/db/version";
import { closeNetwork } from "@/lib/demo/closed";
import { checkDemoDatabase } from "@/lib/demo/database";
import { ensureBuckets } from "@/lib/files/storage";
import { reasonOf } from "@/lib/operations/log";
import { closeQueue, jobQueue } from "@/lib/queue/jobs";
import { settings } from "@/lib/settings/env";

async function main() {
  const { DEMO_MODE } = settings();
  if (DEMO_MODE) closeNetwork();
  await checkDatabaseVersion();
  await checkDemoDatabase();
  await ensureBuckets();
  const daily = { pattern: "17 3 * * *" };
  await jobQueue().upsertJobScheduler("files-clean", daily, { name: "files.clean", data: {} });
  await jobQueue().upsertJobScheduler("sign-in-clean", { pattern: "41 3 * * *" }, { name: "sign-in.clean", data: {} });
  await jobQueue().upsertJobScheduler("events-remind", { every: 60_000 }, { name: "events.remind", data: {} });
  await jobQueue().upsertJobScheduler("offers-check", { every: 60_000 }, { name: "offers.check", data: {} });
  await jobQueue().upsertJobScheduler("apps-calls-clean", { pattern: "23 3 * * *" }, { name: "apps.calls-clean", data: {} });
  await jobQueue().upsertJobScheduler("support-review", { pattern: "13 * * * *" }, { name: "support.review", data: {} });
  await jobQueue().upsertJobScheduler("support-wake", { every: 60_000 }, { name: "support.wake", data: {} });
  await jobQueue().upsertJobScheduler("webhooks-sweep", { every: 60_000 }, { name: "webhooks.sweep", data: {} });
  await jobQueue().upsertJobScheduler("outbox-sweep", { every: 60_000 }, { name: "outbox.sweep", data: {} });
  await jobQueue().upsertJobScheduler("rules-sweep", { every: 60_000 }, { name: "rules.sweep", data: {}, opts: { attempts: 1 } });
  await jobQueue().upsertJobScheduler(
    "channels-sweep",
    { every: 5 * 60_000 },
    { name: "channels.sweep", data: {}, opts: { attempts: 1 } },
  );
  await jobQueue().upsertJobScheduler(
    "health-check",
    { every: 60_000 },
    { name: "health.check", data: {}, opts: { attempts: 1 } },
  );
  await jobQueue().upsertJobScheduler(
    "intake-sweep",
    { every: 60_000 },
    { name: "intake.sweep", data: {}, opts: { attempts: 1 } },
  );
  await jobQueue().upsertJobScheduler("intake-clean", { pattern: "23 4 * * *" }, { name: "intake.clean", data: {} });
  await jobQueue().upsertJobScheduler(
    "calendar-sweep",
    { every: 120_000 },
    { name: "calendar.sweep", data: {}, opts: { attempts: 1 } },
  );
  await jobQueue().upsertJobScheduler(
    "mailbox-sweep",
    { every: 60_000 },
    { name: "mailbox.sweep", data: {}, opts: { attempts: 1 } },
  );
  await jobQueue().upsertJobScheduler(
    "listings-sweep",
    { every: 60_000 },
    { name: "listings.sweep", data: {}, opts: { attempts: 1 } },
  );
  await jobQueue().upsertJobScheduler(
    "moves-sweep",
    { every: 300_000 },
    { name: "moves.sweep", data: {}, opts: { attempts: 1 } },
  );
  await jobQueue().upsertJobScheduler(
    "portals-sweep",
    { every: 120_000 },
    { name: "portals.sync", data: {}, opts: { attempts: 1 } },
  );
  await jobQueue().upsertJobScheduler("portals-compare", { pattern: "11 5 * * *" }, { name: "portals.compare", data: {} });
  await jobQueue().upsertJobScheduler("listings-clean", { pattern: "37 4 * * *" }, { name: "listings.clean", data: {} });
  await jobQueue().upsertJobScheduler("results-summary", { pattern: "7 * * * *" }, { name: "results.summary", data: {} });
  await jobQueue().upsertJobScheduler("retention-run", { pattern: "11 4 * * *" }, { name: "retention.run", data: {} });
  await jobQueue().upsertJobScheduler("support-reread", { pattern: "0 3 * * *" }, { name: "support.reread", data: {} });
  await jobQueue().upsertJobScheduler(
    "support-events-clean",
    { pattern: "30 3 * * *" },
    { name: "support.events-clean", data: {} },
  );
  await jobQueue().upsertJobScheduler(
    "support-actions-clean",
    { pattern: "52 3 * * *" },
    { name: "support.actions-clean", data: {} },
  );
  if (DEMO_MODE)
    await jobQueue().upsertJobScheduler(
      "demo-clean",
      { every: 5 * 60_000 },
      { name: "demo.clean", data: {}, opts: { attempts: 1 } },
    );
  const worker = startWorker(handlers);
  console.log(`${new Date().toISOString()} InvizoCRM worker is ready.`);

  const stop = async (why: string, code = 0) => {
    console.log(`${new Date().toISOString()} InvizoCRM worker stops: ${why}.`);
    // Lets running jobs finish; Docker waits ten seconds before it ends the process.
    await worker.close();
    await Promise.all([closeQueue(), closeDb()]);
    process.exit(code);
  };
  // SIGHUP comes when the terminal that started it closes. Unhandled, it would end the worker without a word.
  for (const signal of ["SIGTERM", "SIGINT", "SIGHUP"] as const) process.once(signal, () => void stop(signal));
  // Whoever runs the worker starts it again; the log says why.
  const broken = (error: unknown) => void stop(`error, ${reasonOf(error)}`, 1).catch(() => process.exit(1));
  process.once("uncaughtException", broken);
  process.once("unhandledRejection", broken);
}

main().catch((error: Error) => {
  console.error(error.message);
  process.exit(1);
});
