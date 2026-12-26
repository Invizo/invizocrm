import { sendTest, testInput } from "@/lib/channels/account";
import { api, readBody } from "@/lib/http/api";

export const POST = api<{ id: string }>(async ({ request, context, params }) =>
  sendTest(context, params.id, await readBody(request, testInput)),
);
