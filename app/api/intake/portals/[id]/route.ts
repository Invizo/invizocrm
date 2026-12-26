import { api, readBody } from "@/lib/http/api";
import { dropPortal, portalInput, savePortal } from "@/lib/intake/connections";

type Params = { id: string };
export const PUT = api<Params>(async ({ request, context, params }) =>
  savePortal(context, params.id, await readBody(request, portalInput)),
);
export const DELETE = api<Params>(({ context, params }) => dropPortal(context, params.id));
