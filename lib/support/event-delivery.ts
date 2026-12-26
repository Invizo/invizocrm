/**
 * Sends one Support event delivery: the URL guard runs before every send, redirects are not followed, 10-second timeout, a 4xx other than 408/429 is final.
 * Ten failed deliveries in a row pause the endpoint and email the workspace's support managers once.
 */
import { UnrecoverableError } from "bullmq";
import type { SupportEventEndpoint } from "@prisma/client";
import { defaultDeliverDeps, postJson, type DeliverDeps, type SendOutcome } from "@/lib/webhooks/post";
import { DELIVERY_HEADER, EVENT_HEADER, SIGNATURE_HEADER, signPayload } from "@/lib/webhooks/signing";
import { systemDb, workspaceDb, workspaceTx } from "@/lib/db";
import { emailSupportManagers } from "@/lib/support/manager-email";
import { readSecret } from "@/lib/security/encrypt";
import { EVENT_DELIVERY_ATTEMPTS, retryAfterMs } from "@/lib/support/event-queue";
import { payloadToSend } from "@/lib/webhooks/record-events";
import {
  buildWebhookPayload,
  enqueueDelivery,
  forgetEndpoints,
  loadSlackContext,
  newEventId,
  renderSlackEvent,
  sampleTicket,
  type SlackEventType,
} from "@/lib/support/events";

export const MAX_EVENT_FAILURES = 10;
export const DELIVERY_KEEP_DAYS = 30;
export const EVENT_USER_AGENT = "Invizo-Support/1.0";

type Sendable = Pick<SupportEventEndpoint, "workspaceId" | "kind" | "urlEncrypted" | "secretEncrypted" | "includePreview">;
type DeliveryRow = { id?: string; eventId: string; eventType: string; payload: unknown; isTest: boolean; createdAt?: Date };

/**
 * What the receiver wrote back is dropped, and only its status code kept: the text would be stored, shown in Support
 * settings and emailed, and a receiver address can be made to point somewhere it should not be read from.
 */
function statusOnly(outcome: SendOutcome): SendOutcome {
  if (outcome.ok || outcome.statusCode === null) return outcome;
  const redirect = outcome.statusCode >= 300 && outcome.statusCode < 400;
  return { ...outcome, error: `HTTP ${outcome.statusCode}${redirect ? ": redirects are not followed" : ""}` };
}

async function send(endpoint: Sendable, delivery: DeliveryRow, deps: DeliverDeps): Promise<SendOutcome> {
  return statusOnly(await post(endpoint, delivery, deps));
}

async function post(endpoint: Sendable, delivery: DeliveryRow, deps: DeliverDeps): Promise<SendOutcome> {
  const url = readSecret(endpoint.urlEncrypted, "support-event");
  if (!url)
    return {
      ok: false,
      statusCode: null,
      error: "The saved address could not be read. Save the connection again.",
      permanent: true,
      blocked: false,
    };
  const headers = { "user-agent": EVENT_USER_AGENT };
  if (endpoint.kind === "slack") {
    const ref = delivery.payload as { ticketId?: string };
    const context =
      delivery.isTest || !ref.ticketId
        ? { ticket: sampleTicket(), preview: "This is what a visitor's first words look like here.", assigneeName: null }
        : await loadSlackContext(endpoint.workspaceId, ref.ticketId);
    if (!context)
      return { ok: false, statusCode: null, error: "The conversation no longer exists.", permanent: true, blocked: false };
    const body = renderSlackEvent({
      type: delivery.eventType as SlackEventType,
      ...context,
      includePreview: endpoint.includePreview,
      isTest: delivery.isTest,
    });
    return postJson(url, JSON.stringify(body), headers, deps);
  }
  const secret = readSecret(endpoint.secretEncrypted, "support-event");
  if (!secret)
    return {
      ok: false,
      statusCode: null,
      error: "The signing secret could not be read. Rotate the secret.",
      permanent: true,
      blocked: false,
    };
  const body = JSON.stringify(await payloadToSend(endpoint.workspaceId, delivery));
  return postJson(
    url,
    body,
    {
      ...headers,
      [EVENT_HEADER]: delivery.eventType,
      [DELIVERY_HEADER]: delivery.eventId,
      [SIGNATURE_HEADER]: signPayload(secret, body, Math.floor(deps.now().getTime() / 1000)),
    },
    deps,
  );
}

async function tellManagers(endpoint: SupportEventEndpoint, reason: string, deps: DeliverDeps) {
  const what = endpoint.kind === "slack" ? "Slack connection" : "webhook";
  await emailSupportManagers(
    endpoint.workspaceId,
    {
      subject: `Support ${what} "${endpoint.name}" was paused`,
      paragraphs: [
        `The last ${MAX_EVENT_FAILURES} support events to the ${what} "${endpoint.name}" could not be delivered, so InvizoCRM paused it.`,
        `Last error: ${reason}`,
        endpoint.kind === "slack"
          ? "Fix the destination, then turn it back on under Settings, Support. Events raised while it is paused are not sent later."
          : "Fix the destination, then turn it back on in the Developers menu under API. Events raised while it is paused are not sent later.",
      ],
      action:
        endpoint.kind === "slack"
          ? { label: "Open Support settings", path: "/settings/support#slack" }
          : { label: "Open the API page", path: "/developers/api#webhooks" },
    },
    deps.sendEmail,
  );
}

/**
 * Processes a queued delivery. `attempt` is 1-based. Throws to make BullMQ retry; throws `UnrecoverableError` when
 * retrying cannot help.
 */
export async function processEventDelivery(
  deliveryId: string,
  attempt: number,
  deps: DeliverDeps = defaultDeliverDeps,
  maxAttempts = EVENT_DELIVERY_ATTEMPTS,
) {
  // The queue knows only the delivery; from here on every query runs inside its workspace.
  const delivery = await systemDb().supportEventDelivery.findUnique({ where: { id: deliveryId }, include: { endpoint: true } });
  if (!delivery || delivery.status === "delivered") return { skipped: true };
  const endpoint = delivery.endpoint;
  const db = workspaceDb(endpoint.workspaceId);
  if (!endpoint.active) {
    await db.supportEventDelivery.update({
      where: { id: deliveryId },
      data: { status: "failed", lastError: "The connection is paused." },
    });
    return { skipped: true };
  }
  const outcome = await send(endpoint, delivery, deps);
  if (outcome.ok) {
    await workspaceTx(endpoint.workspaceId, async (tx) => {
      await tx.supportEventDelivery.update({
        where: { id: deliveryId },
        data: {
          status: "delivered",
          attempts: { increment: 1 },
          lastStatusCode: outcome.statusCode,
          lastError: null,
          nextTryAt: null,
          deliveredAt: deps.now(),
        },
      });
      await tx.supportEventEndpoint.update({ where: { id: endpoint.id }, data: { consecutiveFailures: 0 } });
    });
    return { delivered: true, attempt };
  }
  const final = outcome.permanent || attempt >= maxAttempts;
  await db.supportEventDelivery.update({
    where: { id: deliveryId },
    data: {
      status: final ? (outcome.blocked ? "blocked" : "failed") : "pending",
      attempts: { increment: 1 },
      lastStatusCode: outcome.statusCode,
      lastError: outcome.error,
      // The queue waits twice as long after each failed try.
      nextTryAt: final ? null : new Date(deps.now().getTime() + retryAfterMs(attempt)),
    },
  });
  if (final) {
    const updated = await db.supportEventEndpoint.update({
      where: { id: endpoint.id },
      data: { consecutiveFailures: { increment: 1 } },
    });
    if (updated.active && updated.consecutiveFailures >= MAX_EVENT_FAILURES) {
      const paused = await db.supportEventEndpoint.update({
        where: { id: endpoint.id },
        data: {
          active: false,
          pausedReason: `Paused after ${MAX_EVENT_FAILURES} failed deliveries. Last error: ${outcome.error}`,
        },
      });
      forgetEndpoints(endpoint.workspaceId);
      await tellManagers(paused, outcome.error, deps);
    }
  }
  if (outcome.permanent) throw new UnrecoverableError(outcome.error);
  throw new Error(outcome.error);
}

export class ResendError extends Error {
  constructor(
    message: string,
    readonly status: 404 | 409 = 409,
  ) {
    super(message);
    this.name = "ResendError";
  }
}

/** A person sends a delivery again: the same event with the same content, tried like a new one. */
export async function resendDelivery(workspaceId: string, deliveryId: string): Promise<void> {
  const db = workspaceDb(workspaceId);
  const delivery = await db.supportEventDelivery.findFirst({
    where: { id: deliveryId, workspaceId },
    include: { endpoint: { select: { active: true, kind: true } } },
  });
  if (!delivery || delivery.endpoint.kind !== "webhook") throw new ResendError("This delivery no longer exists.", 404);
  if (delivery.status === "pending") throw new ResendError("This delivery is still being tried.");
  if (!delivery.endpoint.active) throw new ResendError("This webhook is paused. Turn it back on first.");
  const updated = await db.supportEventDelivery.update({
    where: { id: deliveryId },
    data: { status: "pending", attempts: 0, lastError: null, lastStatusCode: null, nextTryAt: null, sentAgain: { increment: 1 } },
  });
  await enqueueDelivery({ workspaceId, deliveryId, again: updated.sentAgain });
}

export const TEST_LIMIT_PER_MINUTE = 5;
export class TestLimitError extends Error {
  constructor() {
    super("Too many test events. Wait a minute and try again.");
    this.name = "TestLimitError";
  }
}

/** "Send test": sent at once with made-up data, logged as a test delivery, and never counted against the endpoint's health. */
export async function sendTestEvent(endpoint: SupportEventEndpoint, deps: DeliverDeps = defaultDeliverDeps) {
  const db = workspaceDb(endpoint.workspaceId);
  const recent = await db.supportEventDelivery.count({
    where: { endpointId: endpoint.id, isTest: true, createdAt: { gte: new Date(deps.now().getTime() - 60_000) } },
  });
  if (recent >= TEST_LIMIT_PER_MINUTE) throw new TestLimitError();
  const eventId = newEventId();
  const eventType = endpoint.kind === "slack" ? "conversation.created" : "test.ping";
  const payload =
    endpoint.kind === "slack"
      ? { slack: true }
      : buildWebhookPayload({ id: eventId, type: eventType, ticket: sampleTicket(), now: deps.now() });
  const delivery = await db.supportEventDelivery.create({
    data: { workspaceId: endpoint.workspaceId, endpointId: endpoint.id, eventId, eventType, payload, isTest: true },
  });
  const outcome = await send(endpoint, { eventId, eventType, payload, isTest: true }, deps);
  await db.supportEventDelivery.update({
    where: { id: delivery.id },
    data: outcome.ok
      ? { status: "delivered", attempts: 1, lastStatusCode: outcome.statusCode, deliveredAt: deps.now() }
      : {
          status: outcome.blocked ? "blocked" : "failed",
          attempts: 1,
          lastStatusCode: outcome.statusCode,
          lastError: outcome.error,
        },
  });
  return outcome.ok
    ? { ok: true as const, statusCode: outcome.statusCode }
    : { ok: false as const, statusCode: outcome.statusCode, error: outcome.error };
}

/** Deliveries are a log, not a record: 30 days is enough to debug a receiver. */
export async function cleanupDeliveries(now = new Date()) {
  const { count } = await systemDb().supportEventDelivery.deleteMany({
    where: { createdAt: { lt: new Date(now.getTime() - DELIVERY_KEEP_DAYS * 86_400_000) } },
  });
  return { removed: count };
}
