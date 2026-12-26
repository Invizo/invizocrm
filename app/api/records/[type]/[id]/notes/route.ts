import { api, readBody } from "@/lib/http/api";
import { definitionFromPath } from "@/lib/records/requests";
import { addNote, noteInput } from "@/lib/records/timeline";

export const POST = api<{ type: string; id: string }>(async ({ request, context, params }) => ({
  id: await addNote(context, definitionFromPath(params.type), params.id, await readBody(request, noteInput)),
}));
