import { api, readBody } from "@/lib/http/api";
import { checkSend, sendInput, sendMatches } from "@/lib/properties/matches";

export const GET = api<{ id: string }>(async ({ context, params }) => checkSend(context, params.id));

export const POST = api<{ id: string }>(async ({ request, context, params }) => {
  await sendMatches(context, params.id, await readBody(request, sendInput));
});
