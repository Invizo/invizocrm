/** Managing a website's custom bot actions. Addresses and secrets never leave the server after saving. */
import { z } from "zod";
import { generateWebhookSecret } from "@/lib/webhooks/signing";
import { workspaceDb } from "@/lib/db";
import { assertSafeOutboundUrl, OutboundUrlError, type LookupFn } from "@/lib/security/outbound-url";
import { encrypt } from "@/lib/security/encrypt";
import { tenantWhere, type Tenant } from "@/lib/support/tenant";
import {
  ACTION_SECRET_PURPOSE,
  buildActionRequest,
  callAction,
  defaultCallDeps,
  type CallDeps,
} from "@/lib/support-bot/actions/call";
import { paramsSchema, readArguments, readParams, type ActionParam } from "@/lib/support-bot/actions/params";
import { finishRun, startRun } from "@/lib/support-bot/actions/runs";

export const MAX_ACTIONS = 10;
export const TEST_LIMIT_PER_MINUTE = 5;

export class ActionError extends Error {
  constructor(
    message: string,
    readonly status: 400 | 404 | 409 | 429 = 400,
    readonly field?: "name" | "description" | "url" | "parameters" | "kind",
  ) {
    super(message);
    this.name = "ActionError";
  }
}

const KEY = /^[a-z][a-z0-9_]{0,39}$/;
export const actionKeyFor = (name: string) =>
  name
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "_")
    .replace(/^_+|_+$/g, "")
    .replace(/^(\d)/, "a_$1")
    .slice(0, 40);

const fields = {
  name: z.string().trim().min(1, "Give it a name.").max(60, "A name is 60 characters at most."),
  description: z
    .string()
    .trim()
    .min(10, "Say when the chatbot should use this, in at least a sentence.")
    .max(400, "400 characters at most."),
  kind: z.enum(["READ", "WRITE"]),
  parameters: paramsSchema,
  url: z.string().trim().min(1, "Paste the address.").max(2000),
};
export const createActionSchema = z.object(fields);
export const updateActionSchema = z.object({
  name: fields.name.optional(),
  description: fields.description.optional(),
  kind: fields.kind.optional(),
  parameters: fields.parameters.optional(),
  url: fields.url.optional(),
  enabled: z.boolean().optional(),
});

export type ActionView = {
  id: string;
  key: string;
  name: string;
  description: string;
  kind: "READ" | "WRITE";
  parameters: ActionParam[];
  urlHint: string;
  enabled: boolean;
  pausedReason: string | null;
  createdAt: string;
};
type Row = {
  id: string;
  key: string;
  name: string;
  description: string;
  kind: string;
  parameters: unknown;
  urlHint: string;
  enabled: boolean;
  pausedReason: string | null;
  createdAt: Date;
};
const toView = (row: Row): ActionView => ({
  id: row.id,
  key: row.key,
  name: row.name,
  description: row.description,
  kind: row.kind === "WRITE" ? "WRITE" : "READ",
  parameters: readParams(row.parameters),
  urlHint: row.urlHint,
  enabled: row.enabled,
  pausedReason: row.pausedReason,
  createdAt: row.createdAt.toISOString(),
});

async function checkedUrl(raw: string, lookup?: LookupFn) {
  try {
    const { url } = await assertSafeOutboundUrl(raw, { lookup });
    return { urlEncrypted: encrypt(url.toString(), ACTION_SECRET_PURPOSE), urlHint: url.hostname };
  } catch (error) {
    if (error instanceof OutboundUrlError) throw new ActionError(error.message, 400, "url");
    throw error;
  }
}

export async function listActions(tenant: Tenant): Promise<ActionView[]> {
  const db = workspaceDb(tenant.workspaceId);
  return (await db.botAction.findMany({ where: tenantWhere(tenant), orderBy: { createdAt: "asc" } })).map(toView);
}

/** Creates an action. Its signing secret is in the result and nowhere else afterwards. */
export async function createAction(
  tenant: Tenant,
  input: z.output<typeof createActionSchema>,
  lookup?: LookupFn,
): Promise<{ action: ActionView; secret: string }> {
  const db = workspaceDb(tenant.workspaceId);
  if ((await db.botAction.count({ where: tenantWhere(tenant) })) >= MAX_ACTIONS)
    throw new ActionError(`A website can have ${MAX_ACTIONS} actions. Delete one to add another.`, 409);
  const key = actionKeyFor(input.name);
  if (!KEY.test(key)) throw new ActionError("Use letters or numbers in the name.", 400, "name");
  if (await db.botAction.findUnique({ where: { websiteId_key: { websiteId: tenant.websiteId, key } }, select: { id: true } }))
    throw new ActionError("This website already has an action with that name.", 409, "name");
  const address = await checkedUrl(input.url, lookup);
  const secret = generateWebhookSecret();
  const row = await db.botAction.create({
    data: {
      ...tenantWhere(tenant),
      key,
      name: input.name,
      description: input.description,
      kind: input.kind,
      parameters: input.parameters,
      ...address,
      secretEncrypted: encrypt(secret, ACTION_SECRET_PURPOSE),
    },
  });
  return { action: toView(row), secret };
}

export async function getAction(tenant: Tenant, id: string) {
  const db = workspaceDb(tenant.workspaceId);
  const row = await db.botAction.findFirst({ where: { id, ...tenantWhere(tenant) } });
  if (!row) throw new ActionError("That action no longer exists.", 404);
  return row;
}

/** Turning an action back on clears its failure count, so one more failure does not pause it again at once. */
export async function updateAction(
  tenant: Tenant,
  id: string,
  input: z.output<typeof updateActionSchema>,
  lookup?: LookupFn,
): Promise<ActionView> {
  const db = workspaceDb(tenant.workspaceId);
  const current = await getAction(tenant, id);
  const address = input.url !== undefined ? await checkedUrl(input.url, lookup) : {};
  const row = await db.botAction.update({
    where: { id: current.id },
    data: {
      ...(input.name !== undefined ? { name: input.name } : {}),
      ...(input.description !== undefined ? { description: input.description } : {}),
      ...(input.kind !== undefined ? { kind: input.kind } : {}),
      ...(input.parameters !== undefined ? { parameters: input.parameters } : {}),
      ...address,
      ...(input.enabled === true ? { enabled: true, consecutiveFailures: 0, pausedReason: null } : {}),
      ...(input.enabled === false ? { enabled: false } : {}),
    },
  });
  return toView(row);
}

export async function deleteAction(tenant: Tenant, id: string) {
  const db = workspaceDb(tenant.workspaceId);
  const current = await getAction(tenant, id);
  await db.botAction.delete({ where: { id: current.id } });
}

/** A new secret; the old one stops working at once. */
export async function rotateActionSecret(tenant: Tenant, id: string) {
  const db = workspaceDb(tenant.workspaceId);
  const current = await getAction(tenant, id);
  const secret = generateWebhookSecret();
  await db.botAction.update({ where: { id: current.id }, data: { secretEncrypted: encrypt(secret, ACTION_SECRET_PURPOSE) } });
  return { secret };
}

export type RunView = {
  id: string;
  status: string;
  test: boolean;
  statusCode: number | null;
  durationMs: number | null;
  error: string | null;
  at: string;
  arguments: Record<string, unknown>;
};
export async function recentRuns(tenant: Tenant, actionId: string): Promise<RunView[]> {
  const db = workspaceDb(tenant.workspaceId);
  const rows = await db.botActionRun.findMany({
    where: { ...tenantWhere(tenant), actionId },
    orderBy: { createdAt: "desc" },
    take: 20,
  });
  return rows.map((r) => ({
    id: r.id,
    status: r.status,
    test: r.isTest,
    statusCode: r.statusCode,
    durationMs: r.durationMs,
    error: r.error,
    at: r.createdAt.toISOString(),
    arguments: Object.fromEntries(
      Object.entries((r.arguments as Record<string, unknown>) ?? {}).filter(([key]) => !key.startsWith("$")),
    ),
  }));
}

/** "Send test": sample values, marked as a test, never counted against the action's health. Returns the reply so the manager can see it. */
export async function testAction(
  tenant: Tenant,
  id: string,
  sample: { name: string; value: string }[],
  deps: CallDeps = defaultCallDeps,
) {
  const db = workspaceDb(tenant.workspaceId);
  const action = await getAction(tenant, id);
  const recent = await db.botActionRun.count({
    where: { actionId: action.id, isTest: true, createdAt: { gte: new Date(deps.now().getTime() - 60_000) } },
  });
  if (recent >= TEST_LIMIT_PER_MINUTE) throw new ActionError("Too many tests. Wait a minute and try again.", 429);
  const args = readArguments(readParams(action.parameters), sample);
  if (!args.ok) throw new ActionError(args.error, 400, "parameters");
  const run = await startRun(tenant, {
    actionId: action.id,
    actionKey: action.key,
    ticketId: null,
    values: args.values,
    isTest: true,
  });
  const request = buildActionRequest({
    runId: run.id,
    key: action.key,
    test: true,
    values: args.values,
    conversation: null,
    visitor: { userId: "test-user", email: "test@example.com", name: "Test Visitor", visitorId: null },
    now: deps.now(),
  });
  const outcome = await callAction(action, request, deps);
  await finishRun(
    tenant,
    run.id,
    outcome.ok
      ? { ok: true, result: outcome.result, statusCode: outcome.statusCode, durationMs: outcome.durationMs }
      : { ok: false, statusCode: outcome.statusCode, error: outcome.error, durationMs: outcome.durationMs },
    deps.now(),
  );
  return outcome.ok
    ? { ok: true as const, statusCode: outcome.statusCode, durationMs: outcome.durationMs, reply: outcome.result }
    : { ok: false as const, statusCode: outcome.statusCode, durationMs: outcome.durationMs, error: outcome.error };
}
