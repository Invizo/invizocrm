/**
 * Calls a custom chatbot action: one signed POST to the workspace's own HTTPS address.
 * The URL guard runs first, redirects are not followed, the wait is 8 seconds and the reply is JSON of 8 KB at most.
 * There is no retry: the visitor is waiting, and repeating a change could make it twice.
 */
import type { BotAction } from "@prisma/client";
import { defaultDeliverDeps, type DeliverDeps } from "@/lib/webhooks/post";
import { DELIVERY_HEADER, EVENT_HEADER, SIGNATURE_HEADER, signPayload } from "@/lib/webhooks/signing";
import { workspaceDb } from "@/lib/db";
import { assertSafeOutboundUrl, OutboundUrlError } from "@/lib/security/outbound-url";
import { readSecret } from "@/lib/security/encrypt";
import { emailSupportManagers } from "@/lib/support/manager-email";
import { websitePath } from "@/lib/support/permissions";
import type { ActionArguments } from "@/lib/support-bot/actions/params";
import type { ActionVisitor } from "@/lib/support-bot/actions/identity";

/** Addresses and signing secrets of actions are encrypted for this purpose only. */
export const ACTION_SECRET_PURPOSE = "bot-action";
export const ACTION_TIMEOUT_MS = 8_000;
export const MAX_REPLY_BYTES = 8 * 1024;
export const MAX_ACTION_FAILURES = 10;
export const ACTION_USER_AGENT = "InvizoCRM-Chatbot/1.0";
export const ACTION_EVENT = "bot.action";

export type CallDeps = Pick<DeliverDeps, "fetch" | "lookup" | "now" | "sendEmail">;
export const defaultCallDeps: CallDeps = defaultDeliverDeps;

export type ActionRequest = {
  id: string;
  action: string;
  test: boolean;
  arguments: ActionArguments;
  conversation: { id: string; reference: string } | null;
  visitor: { userId: string | null; email: string | null; name: string | null } | null;
  sentAt: string;
};

export type CallOutcome =
  | { ok: true; statusCode: number; result: string; durationMs: number }
  | { ok: false; statusCode: number | null; error: string; durationMs: number };

type Callable = Pick<BotAction, "key" | "urlEncrypted" | "secretEncrypted">;

export function buildActionRequest(input: {
  runId: string;
  key: string;
  test: boolean;
  values: ActionArguments;
  conversation: ActionRequest["conversation"];
  visitor: ActionVisitor | null;
  now: Date;
}): ActionRequest {
  const c = input.visitor;
  return {
    id: input.runId,
    action: input.key,
    test: input.test,
    arguments: input.values,
    conversation: input.conversation,
    visitor: c ? { userId: c.userId, email: c.email, name: c.name } : null,
    sentAt: input.now.toISOString(),
  };
}

/** Reads at most `limit` bytes; null when the body is larger, so a huge reply is never held in memory. */
async function readLimited(res: Response, limit: number): Promise<string | null> {
  const reader = res.body?.getReader();
  if (!reader) return "";
  const chunks: Uint8Array[] = [];
  let size = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    size += value.byteLength;
    if (size > limit) {
      await reader.cancel().catch(() => undefined);
      return null;
    }
    chunks.push(value);
  }
  return Buffer.concat(chunks).toString("utf8");
}

export async function callAction(
  action: Callable,
  request: ActionRequest,
  deps: CallDeps = defaultCallDeps,
): Promise<CallOutcome> {
  const started = deps.now().getTime();
  const took = () => Math.max(0, deps.now().getTime() - started);
  const fail = (error: string, statusCode: number | null = null): CallOutcome => ({
    ok: false,
    statusCode,
    error,
    durationMs: took(),
  });
  const url = readSecret(action.urlEncrypted, ACTION_SECRET_PURPOSE);
  const secret = readSecret(action.secretEncrypted, ACTION_SECRET_PURPOSE);
  if (!url || !secret) return fail("The saved address or secret could not be read. Save the action again.");
  try {
    await assertSafeOutboundUrl(url, { lookup: deps.lookup });
  } catch (error) {
    return fail(error instanceof OutboundUrlError ? `Blocked: ${error.message}` : "Blocked: the URL is not allowed.");
  }
  const body = JSON.stringify(request);
  try {
    const res = await deps.fetch(url, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        accept: "application/json",
        "user-agent": ACTION_USER_AGENT,
        [EVENT_HEADER]: ACTION_EVENT,
        [DELIVERY_HEADER]: request.id,
        [SIGNATURE_HEADER]: signPayload(secret, body, Math.floor(deps.now().getTime() / 1000)),
      },
      body,
      redirect: "manual",
      signal: AbortSignal.timeout(ACTION_TIMEOUT_MS),
    });
    if (res.status >= 300 && res.status < 400) return fail(`HTTP ${res.status}: redirects are not followed`, res.status);
    // What an error reply says is dropped: it would be stored and shown, and it is not needed to fix the receiver.
    if (res.status < 200 || res.status >= 300) return fail(`HTTP ${res.status}`, res.status);
    const text = await readLimited(res, MAX_REPLY_BYTES);
    if (text === null) return fail("The reply was larger than 8 KB", res.status);
    try {
      JSON.parse(text);
    } catch {
      return fail("The reply was not JSON", res.status);
    }
    return { ok: true, statusCode: res.status, result: text, durationMs: took() };
  } catch (error) {
    const timedOut = error instanceof Error && (error.name === "TimeoutError" || error.name === "AbortError");
    return fail(timedOut ? "Timed out after 8 seconds" : "Network error: the address could not be reached");
  }
}

/** Counts the outcome against the action's health. Ten failures in a row pause it and tell the managers once. */
export async function settleAction(
  action: Pick<BotAction, "id" | "workspaceId" | "websiteId" | "name">,
  outcome: CallOutcome,
  deps: CallDeps = defaultCallDeps,
) {
  const db = workspaceDb(action.workspaceId);
  if (outcome.ok) {
    await db.botAction.updateMany({ where: { id: action.id, consecutiveFailures: { gt: 0 } }, data: { consecutiveFailures: 0 } });
    return;
  }
  const updated = await db.botAction.update({
    where: { id: action.id },
    data: { consecutiveFailures: { increment: 1 } },
    select: { enabled: true, consecutiveFailures: true },
  });
  if (!updated.enabled || updated.consecutiveFailures < MAX_ACTION_FAILURES) return;
  // Only the request that flips it sends the email.
  const paused = await db.botAction.updateMany({
    where: { id: action.id, enabled: true },
    data: {
      enabled: false,
      pausedReason: `Paused after ${MAX_ACTION_FAILURES} failed calls in a row. Last error: ${outcome.error}`,
    },
  });
  if (!paused.count) return;
  await emailSupportManagers(
    action.workspaceId,
    {
      subject: `Chatbot action "${action.name}" was paused`,
      paragraphs: [
        `The last ${MAX_ACTION_FAILURES} calls to the chatbot action "${action.name}" failed, so it was paused. The chatbot no longer uses it.`,
        `Last error: ${outcome.error}`,
        "Fix the address it calls, then turn the action back on.",
      ],
      action: { label: "Open chatbot actions", path: `${websitePath(action.websiteId, "bot")}#actions` },
    },
    deps.sendEmail,
  );
}
