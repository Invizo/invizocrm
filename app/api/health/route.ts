import { systemDb } from "@/lib/db";
import { workerAlive } from "@/lib/operations/watch-worker";

export const dynamic = "force-dynamic";

/** For Docker and uptime checks. Says only whether the app reaches its database, and whether the worker
 * gave a sign in the last minutes. A silent worker does not make the app unhealthy: restarting the app would not help. */
export async function GET() {
  try {
    await systemDb().$queryRaw`SELECT 1`;
    return Response.json({ ok: true, worker: await workerAlive() });
  } catch {
    return Response.json({ ok: false }, { status: 503 });
  }
}
