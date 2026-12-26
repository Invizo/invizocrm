import { requireSettings } from "@/lib/access/require";
import { api, invalid } from "@/lib/http/api";
import { readForm } from "@/lib/http/body";
import { addFile } from "@/lib/moves/moves";
import { MAX_IMPORT_BYTES } from "@/lib/records/import";

export const POST = api<{ id: string }>(async ({ request, context, params }) => {
  requireSettings(context, "workspace");
  const file = (await readForm(request, MAX_IMPORT_BYTES + 100_000)).get("file");
  if (!(file instanceof File)) throw invalid("Choose a file.");
  return addFile(context, params.id, { name: file.name, bytes: new Uint8Array(await file.arrayBuffer()) });
});
