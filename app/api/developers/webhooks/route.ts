import { z } from "zod";
import { createWebhook, listWebhooks } from "@/lib/developers/webhooks";
import { api, readBody } from "@/lib/http/api";

export const GET = api(async ({ context }) => listWebhooks(context));

/** The signing secret is in this answer and nowhere else afterwards. */
export const POST = api(async ({ request, context }) =>
  Response.json(await createWebhook(context, await readBody(request, z.looseObject({}))), {
    status: 201,
    headers: { "Cache-Control": "no-store" },
  }),
);
