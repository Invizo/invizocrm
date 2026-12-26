import { z } from "zod";
import { api, invalid } from "@/lib/http/api";
import { readForm } from "@/lib/http/body";
import { MAX_IMPORT_BYTES, previewImport, runImport } from "@/lib/records/import";
import { definitionFromPath } from "@/lib/records/requests";

const mappingInput = z.array(z.string().max(40).nullable()).max(200);

/** The file comes with each step, so nothing of it is kept between preview and import. */
export const POST = api<{ type: string }>(async ({ request, context, params }) => {
  const definition = definitionFromPath(params.type);
  if (Number(request.headers.get("content-length") ?? 0) > MAX_IMPORT_BYTES + 100_000)
    throw invalid("This file is larger than 10 MB. Split it and import the parts.");
  const form = await readForm(request, MAX_IMPORT_BYTES + 100_000);
  const file = form.get("file");
  if (!(file instanceof File)) throw invalid("Choose a file.");
  let mapping: (string | null)[] | undefined;
  if (form.get("mapping")) {
    try {
      mapping = mappingInput.parse(JSON.parse(String(form.get("mapping"))));
    } catch {
      throw invalid("The columns could not be read.");
    }
  }
  const upload = { name: file.name, bytes: new Uint8Array(await file.arrayBuffer()) };
  if (form.get("step") === "run" && mapping)
    return runImport(context, definition, upload, mapping, form.get("duplicates") !== "add");
  return previewImport(context, definition, upload, mapping);
});
