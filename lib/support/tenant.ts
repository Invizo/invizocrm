export type Tenant = { workspaceId: string; websiteId: number };

export class TenantRequiredError extends Error {
  constructor() {
    super("A support request needs a workspace and a website");
    this.name = "TenantRequiredError";
  }
}

/** Every support query starts here, so a missing website fails instead of reading across websites. */
export function requireTenant(input: { workspaceId?: string | null; websiteId?: number | null } | null | undefined): Tenant {
  const workspaceId = input?.workspaceId;
  const websiteId = input?.websiteId;
  if (!workspaceId || typeof websiteId !== "number" || !Number.isInteger(websiteId) || websiteId <= 0)
    throw new TenantRequiredError();
  return { workspaceId, websiteId };
}

export function tenantWhere(tenant: Tenant) {
  return { workspaceId: tenant.workspaceId, websiteId: tenant.websiteId };
}

/** Read scope for what spans websites: the inbox list, counts, figures and live updates. Every write still takes a Tenant. */
export type InboxScope = { workspaceId: string; websiteIds: number[] };

/** The scope of a single website. */
export const scopeOf = (tenant: Tenant): InboxScope => ({ workspaceId: tenant.workspaceId, websiteIds: [tenant.websiteId] });

export function scopeWhere(scope: InboxScope) {
  return { workspaceId: scope.workspaceId, websiteId: { in: scope.websiteIds } };
}
