import { api, readBody } from "@/lib/http/api";
import { listOutgoing, saveOutgoing } from "@/lib/listings/outgoing";
import { outgoingInput } from "@/lib/listings/outgoing-shape";

export const GET = api(async ({ context }) => ({ feeds: await listOutgoing(context) }));

export const POST = api(async ({ request, context }) => {
  await saveOutgoing(context, null, await readBody(request, outgoingInput));
});
