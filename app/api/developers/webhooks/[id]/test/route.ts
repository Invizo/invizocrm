import { testWebhook } from "@/lib/developers/webhooks";
import { api } from "@/lib/http/api";

/** Sends made-up data now and says what the address answered. */
export const POST = api<{ id: string }>(async ({ context, params }) => testWebhook(context, params.id));
