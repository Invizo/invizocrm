import { Readable } from "node:stream";
import { createGzip } from "node:zlib";
import { api } from "@/lib/http/api";
import { reasonOf } from "@/lib/operations/log";
import { startExport } from "@/lib/operations/export";

/** The whole workspace as one file, written while it is read. Admins only. */
export const GET = api(async ({ context }) => {
  const { name, body } = await startExport(context);
  const source = Readable.from(body);
  const zipped = createGzip({ level: 6 });
  // A broken export ends without its last part, and loading refuses such a file.
  source.on("error", (error) => {
    console.error(`[export] workspace ${context.workspaceId}: ${reasonOf(error)}`);
    zipped.destroy(error);
  });
  zipped.on("close", () => source.destroy());
  return new Response(Readable.toWeb(source.pipe(zipped)) as ReadableStream, {
    headers: {
      "content-type": "application/gzip",
      "content-disposition": `attachment; filename="${name}"`,
      "cache-control": "no-store",
    },
  });
});
