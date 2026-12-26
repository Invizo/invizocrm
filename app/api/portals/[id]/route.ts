import { api, readBody } from "@/lib/http/api";
import { actOnPortal, changePortal, forgetPortal } from "@/lib/portals/connections";
import { portalAct, portalChange } from "@/lib/portals/shape";

type Params = { id: string };
export const PUT = api<Params>(async ({ request, context, params }) => {
  await changePortal(context, params.id, await readBody(request, portalChange));
});
export const POST = api<Params>(async ({ request, context, params }) => {
  await actOnPortal(context, params.id, await readBody(request, portalAct));
});
export const DELETE = api<Params>(async ({ context, params }) => {
  await forgetPortal(context, params.id);
});
