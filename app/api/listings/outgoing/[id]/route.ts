import { api, readBody } from "@/lib/http/api";
import { actOnOutgoing, endOutgoing, outgoingAct, saveOutgoing } from "@/lib/listings/outgoing";
import { outgoingInput } from "@/lib/listings/outgoing-shape";

export const PUT = api<{ id: string }>(async ({ request, context, params }) => {
  await saveOutgoing(context, params.id, await readBody(request, outgoingInput));
});

export const POST = api<{ id: string }>(async ({ request, context, params }) => {
  await actOnOutgoing(context, params.id, await readBody(request, outgoingAct));
});

export const DELETE = api<{ id: string }>(async ({ context, params }) => {
  await endOutgoing(context, params.id);
});
