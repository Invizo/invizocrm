import { api, readBody } from "@/lib/http/api";
import { mappingInput, saveMapping } from "@/lib/moves/espocrm/connection";

export const PATCH = api(async ({ request, context }) => saveMapping(context, await readBody(request, mappingInput)));
