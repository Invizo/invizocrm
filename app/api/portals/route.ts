import { api, readBody } from "@/lib/http/api";
import { addPortal, listPortals } from "@/lib/portals/connections";
import { portalInput } from "@/lib/portals/shape";

export const GET = api(({ context }) => listPortals(context));
export const POST = api(async ({ request, context }) => addPortal(context, await readBody(request, portalInput)));
