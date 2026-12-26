import { api, readBody } from "@/lib/http/api";
import { changeMatch, matchChange } from "@/lib/properties/matches";

export const PATCH = api<{ id: string }>(async ({ request, context, params }) => {
  await changeMatch(context, params.id, await readBody(request, matchChange));
});
