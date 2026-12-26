import { api, readBody } from "@/lib/http/api";
import { convertInput, convertLead } from "@/lib/records/leads";

export const POST = api<{ id: string }>(async ({ request, context, params }) =>
  convertLead(context, params.id, await readBody(request, convertInput)),
);
