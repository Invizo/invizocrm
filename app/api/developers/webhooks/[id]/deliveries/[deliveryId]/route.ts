import { sendDeliveryAgain } from "@/lib/developers/webhooks";
import { api } from "@/lib/http/api";

/** Sends one delivery again with the same content. */
export const POST = api<{ id: string; deliveryId: string }>(async ({ context, params }) => {
  await sendDeliveryAgain(context, params.id, params.deliveryId);
});
