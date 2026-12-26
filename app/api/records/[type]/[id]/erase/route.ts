import { api } from "@/lib/http/api";
import { erasePerson } from "@/lib/records/erase";
import { definitionFromPath } from "@/lib/records/requests";

export const POST = api<{ type: string; id: string }>(async ({ context, params }) => {
  await erasePerson(context, definitionFromPath(params.type), params.id);
});
