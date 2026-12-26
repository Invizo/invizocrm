/** The record of what the chatbot ran, and the limits counted from it. */
import type { Prisma } from "@prisma/client";
import { systemDb, workspaceDb } from "@/lib/db";
import { tenantWhere, type Tenant } from "@/lib/support/tenant";
import type { ActionArguments } from "@/lib/support-bot/actions/params";

export const MAX_ACTIONS_PER_TURN = 2;
export const MAX_ACTIONS_PER_HOUR = 10;
export const CONFIRM_MINUTES = 10;
export const RUN_KEEP_DAYS = 30;
/** What is kept of a reply for the team to look at. */
export const MAX_STORED_RESULT = 2_000;

export type RunStatus = "WAITING" | "DONE" | "FAILED" | "DECLINED" | "EXPIRED";

/** Rides along with a waiting run: the visitor's question, so the answer after their yes is to what they asked, or for a viewing or a call back the words they agreed to. */
const QUESTION_KEY = "$question";
export const runQuestion = (stored: unknown) => {
  const question = (stored as Record<string, unknown> | null)?.[QUESTION_KEY];
  return typeof question === "string" ? question : null;
};
export function runValues(stored: unknown): ActionArguments {
  const values: ActionArguments = {};
  for (const [name, value] of Object.entries((stored as Record<string, unknown> | null) ?? {})) {
    if (name !== QUESTION_KEY && (typeof value === "string" || typeof value === "number" || typeof value === "boolean"))
      values[name] = value;
  }
  return values;
}

/** True while this conversation may still run an action this hour. */
export async function hasActionRoom(tenant: Tenant, ticketId: string, now = new Date()) {
  const db = workspaceDb(tenant.workspaceId);
  const used = await db.botActionRun.count({
    where: { ...tenantWhere(tenant), ticketId, isTest: false, createdAt: { gte: new Date(now.getTime() - 3_600_000) } },
  });
  return used < MAX_ACTIONS_PER_HOUR;
}

export async function startRun(
  tenant: Tenant,
  input: {
    actionId: string | null;
    actionKey: string;
    ticketId: string | null;
    values: ActionArguments;
    isTest?: boolean;
    waiting?: { question: string; now: Date };
  },
) {
  const db = workspaceDb(tenant.workspaceId);
  const args: Prisma.InputJsonObject = input.waiting ? { ...input.values, [QUESTION_KEY]: input.waiting.question } : input.values;
  return db.botActionRun.create({
    data: {
      ...tenantWhere(tenant),
      actionId: input.actionId,
      actionKey: input.actionKey,
      ticketId: input.ticketId,
      isTest: input.isTest ?? false,
      status: input.waiting ? "WAITING" : "DONE",
      arguments: args,
      expiresAt: input.waiting ? new Date(input.waiting.now.getTime() + CONFIRM_MINUTES * 60_000) : null,
    },
    select: { id: true },
  });
}

export async function finishRun(
  tenant: Tenant,
  runId: string,
  outcome: { ok: boolean; result?: string; statusCode?: number | null; error?: string; durationMs?: number },
  now = new Date(),
) {
  await workspaceDb(tenant.workspaceId).botActionRun.updateMany({
    where: { id: runId, ...tenantWhere(tenant) },
    data: {
      status: outcome.ok ? "DONE" : "FAILED",
      result: outcome.result?.slice(0, MAX_STORED_RESULT) ?? null,
      statusCode: outcome.statusCode ?? null,
      error: outcome.error?.slice(0, 300) ?? null,
      durationMs: outcome.durationMs ?? null,
      finishedAt: now,
    },
  });
}

/**
 * Takes a waiting run for this conversation exactly once. Null when it is not this conversation's, was already
 * answered, or has expired: in each case nothing runs.
 */
export async function claimWaitingRun(tenant: Tenant, ticketId: string, runId: string, answer: "yes" | "no", now = new Date()) {
  const db = workspaceDb(tenant.workspaceId);
  const claimed = await db.botActionRun.updateMany({
    where: { id: runId, ticketId, ...tenantWhere(tenant), status: "WAITING", expiresAt: { gt: now } },
    data: answer === "yes" ? { status: "FAILED", error: "Started and not finished" } : { status: "DECLINED", finishedAt: now },
  });
  if (!claimed.count) return null;
  return db.botActionRun.findUnique({ where: { id: runId }, include: { action: true } });
}

const openRun = (tenant: Tenant, ticketId: string, now: Date): Prisma.BotActionRunWhereInput => ({
  ...{ ...tenantWhere(tenant), ticketId, status: "WAITING", expiresAt: { gt: now } },
});

/** The question this conversation still has to answer, if there is one. */
export const waitingRun = (tenant: Tenant, ticketId: string, now = new Date()) =>
  workspaceDb(tenant.workspaceId).botActionRun.findFirst({
    where: openRun(tenant, ticketId, now),
    orderBy: { createdAt: "desc" },
    select: { id: true, actionKey: true, actionId: true, arguments: true },
  });

/** The visitor wrote something else instead of answering: what was waiting no longer is. */
export async function dropWaitingRuns(tenant: Tenant, ticketId: string, now = new Date()) {
  const db = workspaceDb(tenant.workspaceId);
  await db.botActionRun.updateMany({
    where: { ...tenantWhere(tenant), ticketId, status: "WAITING" },
    data: { status: "EXPIRED", finishedAt: now },
  });
}

export async function cleanupActionRuns(now = new Date()) {
  const { count } = await systemDb().botActionRun.deleteMany({
    where: { createdAt: { lt: new Date(now.getTime() - RUN_KEEP_DAYS * 86_400_000) } },
  });
  return { removed: count };
}
