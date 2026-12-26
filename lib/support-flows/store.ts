import { Prisma } from "@prisma/client";
import { workspaceDb, workspaceTx } from "@/lib/db";
import { tenantWhere, type Tenant } from "@/lib/support/tenant";
import { articleIds, definitionSchema, publishProblem, type Definition, type Problem, type Trigger } from "./definition";
import { moved } from "./draft";

export const MAX_FLOWS = 20;

export class FlowStoreError extends Error {
  constructor(
    readonly code: "not_found" | "invalid" | "too_many",
    message: string,
    readonly problem?: Problem,
  ) {
    super(message);
    this.name = "FlowStoreError";
  }
}

export type FlowSummary = {
  id: string;
  name: string;
  enabled: boolean;
  draft: Definition;
  published: boolean;
  /** What starts the version visitors get. */ starts: Trigger | null;
  /** The draft differs from what visitors get. */ changed: boolean;
  updatedAt: string;
};

const json = (value: unknown) => value as Prisma.InputJsonValue;
// jsonb forgets the order of keys, so two copies of one definition are compared with their keys sorted.
const stable = (value: unknown) =>
  JSON.stringify(value, (_key, v) =>
    v && typeof v === "object" && !Array.isArray(v)
      ? Object.fromEntries(Object.entries(v).sort(([a], [b]) => a.localeCompare(b)))
      : v,
  );

const inOrder = [{ sortOrder: "asc" }, { createdAt: "asc" }] satisfies Prisma.SupportFlowOrderByWithRelationInput[];

/** In the manager's order, which decides when several fit one conversation. */
export async function listFlows(tenant: Tenant): Promise<FlowSummary[]> {
  const db = workspaceDb(tenant.workspaceId);
  const flows = await db.supportFlow.findMany({
    where: tenantWhere(tenant),
    orderBy: inOrder,
  });
  const versions = await db.supportFlowVersion.findMany({
    where: { ...tenantWhere(tenant), id: { in: flows.flatMap((f) => (f.publishedVersionId ? [f.publishedVersionId] : [])) } },
    select: { id: true, definition: true },
  });
  const live = new Map(versions.map((v) => [v.id, v.definition]));
  return flows.map((flow) => ({
    id: flow.id,
    name: flow.name,
    enabled: flow.enabled,
    draft: flow.draft as unknown as Definition,
    published: Boolean(flow.publishedVersionId),
    starts: flow.publishedVersionId ? ((live.get(flow.publishedVersionId) as Definition | undefined)?.trigger ?? null) : null,
    changed: !flow.publishedVersionId || stable(live.get(flow.publishedVersionId)) !== stable(flow.draft),
    updatedAt: flow.updatedAt.toISOString(),
  }));
}

async function owned(tenant: Tenant, id: string) {
  const db = workspaceDb(tenant.workspaceId);
  const flow = await db.supportFlow.findFirst({ where: { id, ...tenantWhere(tenant) } });
  if (!flow) throw new FlowStoreError("not_found", "Flow not found");
  return flow;
}

function cleanName(name: string) {
  const clean = name.trim().slice(0, 60);
  if (!clean) throw new FlowStoreError("invalid", "Give the flow a name.");
  return clean;
}

function parsed(draft: unknown) {
  const result = definitionSchema.safeParse(draft);
  if (!result.success) throw new FlowStoreError("invalid", result.error.issues[0]?.message ?? "Check the flow.");
  return result.data;
}

export async function createFlow(tenant: Tenant, name: string) {
  const db = workspaceDb(tenant.workspaceId);
  if ((await db.supportFlow.count({ where: tenantWhere(tenant) })) >= MAX_FLOWS)
    throw new FlowStoreError("too_many", `A website can have at most ${MAX_FLOWS} flows.`);
  const last = await db.supportFlow.aggregate({ where: tenantWhere(tenant), _max: { sortOrder: true } });
  const draft: Definition = { trigger: { type: "new" }, steps: [{ id: "s1", type: "message", text: "" }] };
  return db.supportFlow.create({
    data: { ...tenantWhere(tenant), name: cleanName(name), draft: json(draft), sortOrder: (last._max.sortOrder ?? 0) + 1 },
    select: { id: true },
  });
}

export async function saveFlow(tenant: Tenant, id: string, input: { name?: string; draft?: unknown; enabled?: boolean }) {
  const db = workspaceDb(tenant.workspaceId);
  await owned(tenant, id);
  await db.supportFlow.update({
    where: { id },
    data: {
      ...(input.name === undefined ? {} : { name: cleanName(input.name) }),
      ...(input.draft === undefined ? {} : { draft: json(parsed(input.draft)) }),
      // Switching on or off takes effect at once; it changes no step.
      ...(input.enabled === undefined ? {} : { enabled: input.enabled }),
    },
  });
}

/** Changes which flow starts when several fit. Takes effect at once for new conversations. */
export const moveFlow = (tenant: Tenant, id: string, by: -1 | 1) =>
  workspaceTx(tenant.workspaceId, async (db) => {
    // Two managers moving flows at once would otherwise both write an order from the same reading.
    await db.$queryRaw`SELECT 1 FROM "SupportFlow" WHERE "websiteId" = ${tenant.websiteId} ORDER BY "id" FOR UPDATE`;
    const flows = await db.supportFlow.findMany({ where: tenantWhere(tenant), orderBy: inOrder, select: { id: true } });
    const from = flows.findIndex((flow) => flow.id === id);
    if (from < 0) throw new FlowStoreError("not_found", "Flow not found");
    for (const [index, flow] of moved(flows, from, by).entries())
      await db.supportFlow.updateMany({ where: { id: flow.id, ...tenantWhere(tenant) }, data: { sortOrder: index + 1 } });
  });

export async function publishedArticles(tenant: Tenant) {
  const db = workspaceDb(tenant.workspaceId);
  return db.helpArticle.findMany({
    where: { ...tenantWhere(tenant), status: "PUBLISHED" },
    orderBy: { title: "asc" },
    select: { id: true, title: true, slug: true },
  });
}

/** Copies the draft into a version visitors get from now on. A conversation already inside the flow keeps its own. */
export async function publishFlow(tenant: Tenant, id: string) {
  const db = workspaceDb(tenant.workspaceId);
  const flow = await owned(tenant, id);
  const definition = parsed(flow.draft);
  const ids = articleIds(definition.steps);
  const found = ids.length
    ? await db.helpArticle.findMany({
        where: { ...tenantWhere(tenant), id: { in: ids }, status: "PUBLISHED" },
        select: { id: true },
      })
    : [];
  const problem = publishProblem(definition, new Set(found.map((a) => a.id)));
  if (problem) throw new FlowStoreError("invalid", problem.message, problem);
  const trimmed: Definition =
    definition.trigger.type === "new"
      ? definition
      : {
          ...definition,
          trigger: { ...definition.trigger, values: definition.trigger.values.map((v) => v.trim()).filter(Boolean) },
        };
  const last = await db.supportFlowVersion.aggregate({ where: { flowId: id, ...tenantWhere(tenant) }, _max: { number: true } });
  const version = await db.supportFlowVersion.create({
    data: { ...tenantWhere(tenant), flowId: id, number: (last._max.number ?? 0) + 1, definition: json(trimmed) },
  });
  await db.supportFlow.update({ where: { id }, data: { publishedVersionId: version.id, draft: json(trimmed) } });
  return { version: version.number };
}

export async function deleteFlow(tenant: Tenant, id: string) {
  const db = workspaceDb(tenant.workspaceId);
  const { count } = await db.supportFlow.deleteMany({ where: { id, ...tenantWhere(tenant) } });
  if (!count) throw new FlowStoreError("not_found", "Flow not found");
}
