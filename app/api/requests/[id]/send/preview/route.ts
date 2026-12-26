import { api, readBody } from "@/lib/http/api";
import { previewSend, sendInput } from "@/lib/properties/matches";

export const POST = api<{ id: string }>(async ({ request, context, params }) =>
  previewSend(context, params.id, await readBody(request, sendInput)),
);
