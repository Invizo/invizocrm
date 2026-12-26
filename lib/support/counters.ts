import { workspaceDb } from "@/lib/db";
import type { Tenant } from "@/lib/support/tenant";

export function monthPeriod(now = new Date()) {
  return now.toISOString().slice(0, 7);
}

/** Adds to a running count in one statement, so concurrent requests never lose an update. */
export async function bumpCounter(tenant: Tenant, key: string, by = 1, period = monthPeriod()) {
  const db = workspaceDb(tenant.workspaceId);
  const row = await db.supportCounter.upsert({
    where: { workspaceId_websiteId_key_period: { ...tenant, key, period } },
    create: { ...tenant, key, period, value: by },
    update: { value: { increment: by } },
    select: { value: true },
  });
  return row.value;
}

export async function readCounter(tenant: Tenant, key: string, period = monthPeriod()) {
  const db = workspaceDb(tenant.workspaceId);
  const row = await db.supportCounter.findUnique({
    where: { workspaceId_websiteId_key_period: { ...tenant, key, period } },
    select: { value: true },
  });
  return row?.value ?? 0;
}
