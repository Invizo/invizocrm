import { api } from "@/lib/http/api";
import { relatedRecords } from "@/lib/records/engine";
import { definitionFromPath } from "@/lib/records/requests";

export const GET = api<{ type: string; id: string }>(async ({ context, params }) => ({
  groups: await relatedRecords(context, definitionFromPath(params.type), params.id),
}));
