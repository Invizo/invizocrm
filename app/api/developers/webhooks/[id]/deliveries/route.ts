import { webhookDeliveries } from "@/lib/developers/webhooks";
import { api } from "@/lib/http/api";

/** The latest deliveries: event, time, result and next try. What was sent is not part of it. */
export const GET = api<{ id: string }>(async ({ context, params }) => webhookDeliveries(context, params.id));
