import { apiKeyInput, createApiKey, listApiKeys } from "@/lib/api/keys";
import { api, readBody } from "@/lib/http/api";

export const GET = api(async ({ context }) => ({ keys: await listApiKeys(context) }));

/** The key is in this answer and nowhere else afterwards. */
export const POST = api(async ({ request, context }) =>
  Response.json(await createApiKey(context, await readBody(request, apiKeyInput)), {
    status: 201,
    headers: { "Cache-Control": "no-store" },
  }),
);
