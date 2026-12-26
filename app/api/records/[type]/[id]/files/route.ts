import { api, readBody } from "@/lib/http/api";
import { fileInput, sendable, startRecordFile } from "@/lib/records/files";
import { definitionFromPath } from "@/lib/records/requests";

export const POST = api<{ type: string; id: string }>(async ({ request, context, params }) => {
  const input = await readBody(request, fileInput);
  return sendable(startRecordFile(context, definitionFromPath(params.type), params.id, input));
});
