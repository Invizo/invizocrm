import { api, readBody } from "@/lib/http/api";
import { mailInput, previewTemplate } from "@/lib/templates/write";

export const POST = api(async ({ request, context }) => previewTemplate(context, await readBody(request, mailInput)));
