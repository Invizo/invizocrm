/** Runs once when the server starts, before the first request. */
export async function register() {
  if (process.env.NEXT_RUNTIME !== "nodejs") return;
  const { startChecks } = await import("@/lib/settings/start");
  await startChecks();
  (await import("@/lib/operations/watch-worker")).keepWatch();
}
