import { api, readBody } from "@/lib/http/api";
import { deleteTemplate, saveTemplate, templateInput } from "@/lib/templates/store";

type Params = { id: string };

export const PUT = api<Params>(async ({ request, context, params }) =>
  saveTemplate(context, params.id, await readBody(request, templateInput)),
);

export const DELETE = api<Params>(({ context, params }) => deleteTemplate(context, params.id));
