import { newWebhookSecret } from "@/lib/developers/webhooks";
import { api } from "@/lib/http/api";

/** A new signing secret, returned once. */
export const POST = api<{ id: string }>(async ({ context, params }) =>
  Response.json(await newWebhookSecret(context, params.id), { headers: { "Cache-Control": "no-store" } }),
);
