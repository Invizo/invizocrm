import { fieldsInput, saveTemplateFields } from "@/lib/channels/account";
import { api, readBody } from "@/lib/http/api";

export const PATCH = api<{ id: string }>(async ({ request, context, params }) =>
  saveTemplateFields(context, params.id, await readBody(request, fieldsInput)),
);
