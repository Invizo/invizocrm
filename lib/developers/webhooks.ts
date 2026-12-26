import type { CrmContext } from "@/lib/access/context";
import { requireSettings } from "@/lib/access/require";
import { workspaceDb } from "@/lib/db";
import { ApiError, invalid, notFound } from "@/lib/http/errors";
import { ResendError, resendDelivery, sendTestEvent, TestLimitError } from "@/lib/support/event-delivery";
import * as endpoints from "@/lib/support/event-endpoints";

/**
 * Webhooks as the Developers page manages them. They can carry every main record, so only admins reach them; people
 * who manage support keep the Slack connections. The sending and the signing are the ones support events use.
 */
type By = Pick<CrmContext, "workspaceId" | "access" | "user">;

async function readable<T>(work: () => Promise<T>): Promise<T> {
  try {
    return await work();
  } catch (error) {
    if (error instanceof endpoints.EndpointError) {
      if (error.status === 404) throw notFound("This webhook");
      throw error.field
        ? invalid(error.message, { [error.field]: error.message })
        : new ApiError(error.status, "refused", error.message);
    }
    if (error instanceof ResendError) throw new ApiError(error.status, "refused", error.message);
    if (error instanceof TestLimitError) throw new ApiError(429, "too_many", error.message);
    throw error;
  }
}

/** The webhook, if it is one of this workspace and not a Slack connection. */
async function webhook(by: By, id: string) {
  requireSettings(by, "developers");
  const row = await endpoints.getEndpoint(by.workspaceId, id);
  if (row.kind !== "webhook") throw notFound("This webhook");
  return row;
}

export async function listWebhooks(by: By) {
  requireSettings(by, "developers");
  const [all, websites] = await Promise.all([
    endpoints.listEndpoints(by.workspaceId),
    workspaceDb(by.workspaceId).website.findMany({
      where: { workspaceId: by.workspaceId },
      select: { id: true, name: true },
      orderBy: { name: "asc" },
    }),
  ]);
  return { webhooks: all.filter((row) => row.kind === "webhook"), websites };
}

export const createWebhook = (by: By, input: unknown) =>
  readable(async () => {
    requireSettings(by, "developers");
    const parsed = endpoints.createEndpointSchema.parse({ ...(input as object), kind: "webhook" });
    return endpoints.createEndpoint(by.workspaceId, parsed, undefined, by.user.id);
  });

export const updateWebhook = (by: By, id: string, input: unknown) =>
  readable(async () => {
    await webhook(by, id);
    return endpoints.updateEndpoint(by.workspaceId, id, endpoints.updateEndpointSchema.parse(input));
  });

export const deleteWebhook = (by: By, id: string) =>
  readable(async () => {
    await webhook(by, id);
    await endpoints.deleteEndpoint(by.workspaceId, id);
  });

export const newWebhookSecret = (by: By, id: string) =>
  readable(async () => {
    await webhook(by, id);
    return { secret: await endpoints.rotateSecret(by.workspaceId, id) };
  });

export const testWebhook = (by: By, id: string) => readable(async () => sendTestEvent(await webhook(by, id)));

export const webhookDeliveries = (by: By, id: string) =>
  readable(async () => {
    await webhook(by, id);
    return { deliveries: await endpoints.recentDeliveries(by.workspaceId, id, 50) };
  });

export const sendDeliveryAgain = (by: By, id: string, deliveryId: string) =>
  readable(async () => {
    const row = await webhook(by, id);
    const owned = await workspaceDb(by.workspaceId).supportEventDelivery.count({ where: { id: deliveryId, endpointId: row.id } });
    if (!owned) throw notFound("This delivery");
    await resendDelivery(by.workspaceId, deliveryId);
  });
