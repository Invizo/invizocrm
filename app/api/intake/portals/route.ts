import { api, readBody } from "@/lib/http/api";
import { portalInput, savePortal } from "@/lib/intake/connections";

export const POST = api(async ({ request, context }) => savePortal(context, null, await readBody(request, portalInput)));
