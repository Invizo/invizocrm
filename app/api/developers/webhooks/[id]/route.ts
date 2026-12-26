import { z } from "zod";
import { deleteWebhook, updateWebhook } from "@/lib/developers/webhooks";
import { api, readBody } from "@/lib/http/api";

type Params = { id: string };

export const PATCH = api<Params>(async ({ request, context, params }) => ({
  webhook: await updateWebhook(context, params.id, await readBody(request, z.looseObject({}))),
}));

export const DELETE = api<Params>(async ({ context, params }) => {
  await deleteWebhook(context, params.id);
});
