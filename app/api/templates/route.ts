import { api, readBody } from "@/lib/http/api";
import { listTemplates, saveTemplate, templateInput } from "@/lib/templates/store";

export const GET = api(({ context }) => listTemplates(context));

export const POST = api(async ({ request, context }) => saveTemplate(context, null, await readBody(request, templateInput)));
