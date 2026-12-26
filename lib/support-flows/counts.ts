import { workspaceDb } from "@/lib/db";
import { tenantWhere, type Tenant } from "@/lib/support/tenant";

/** A run still waiting after a day has been left, whatever it says. */
export const STALE_MS = 24 * 60 * 60 * 1000;

export type FlowCounts = {
  /** False until any visitor has reached the flow, whatever the period. */ reached: boolean;
  started: number;
  finished: number;
  handed: number;
  left: number;
  /** Runs in which the flow itself saved a lead or booked a viewing. */ leads: number;
  viewings: number;
  /** How many of the runs that were left stand at which step, by step id. */ stops: Record<string, number>;
};

export const noCounts = (reached = false): FlowCounts => ({
  ...{ reached, started: 0, finished: 0, handed: 0, left: 0, leads: 0, viewings: 0, stops: {} },
});

type Group = { flowId: string; status: string; left: boolean; step: string | null } & Record<
  "runs" | "leads" | "viewings",
  number
>;

/** Per flow, from recorded runs only: those started in the period and how they stand now. */
export async function flowCounts(tenant: Tenant, days: number, now = new Date()): Promise<Record<string, FlowCounts>> {
  const db = workspaceDb(tenant.workspaceId);
  const since = new Date(now.getTime() - days * 86_400_000);
  const stale = new Date(now.getTime() - STALE_MS);
  const [ever, groups] = await Promise.all([
    db.supportFlowRun.groupBy({ by: ["flowId"], where: tenantWhere(tenant), _count: { _all: true } }),
    // The columns hold UTC without saying so; a bare comparison would read them in the time zone of the database.
    db.$queryRaw<Group[]>`
      SELECT "flowId", "status", "left", CASE WHEN "left" THEN "state"->>'at' END AS "step",
        count(*)::int AS "runs",
        (count(*) FILTER (WHERE "state"->>'lead' = 'true'))::int AS "leads",
        (count(*) FILTER (WHERE "state"->>'booked' = 'true'))::int AS "viewings"
      FROM (
        SELECT *, "status" = 'RUNNING' AND "updatedAt" < (${stale}::timestamptz AT TIME ZONE 'UTC') AS "left"
        FROM "SupportFlowRun"
        WHERE "workspaceId" = ${tenant.workspaceId} AND "websiteId" = ${tenant.websiteId}
          AND "startedAt" >= (${since}::timestamptz AT TIME ZONE 'UTC')
      ) AS "Run"
      GROUP BY 1, 2, 3, 4`,
  ]);
  const counts = Object.fromEntries(ever.map((row) => [row.flowId, noCounts(true)]));
  for (const { flowId, status, left, step, runs, leads, viewings } of groups) {
    const flow = (counts[flowId] ??= noCounts(true));
    flow.started += runs;
    flow.leads += leads;
    flow.viewings += viewings;
    if (status === "FINISHED") flow.finished += runs;
    if (status === "HANDED") flow.handed += runs;
    if (!left) continue;
    flow.left += runs;
    if (step) flow.stops[step] = (flow.stops[step] ?? 0) + runs;
  }
  return counts;
}
