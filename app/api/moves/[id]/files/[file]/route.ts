import { z } from "zod";
import { api, readBody } from "@/lib/http/api";
import { MOVE_KINDS } from "@/lib/moves/fields";
import { changeFile, refusedRows, removeFile } from "@/lib/moves/moves";

type Params = { id: string; file: string };
const input = z.strictObject({
  kind: z.enum(MOVE_KINDS).optional(),
  matching: z.array(z.string().max(40).nullable()).max(300).optional(),
  matchingId: z.string().max(40).optional(),
});

/** The refused rows, with the reason in front. */
export const GET = api<Params>(
  async ({ context, params }) =>
    new Response(await refusedRows(context, params.id, params.file), {
      headers: {
        "content-type": "text/csv; charset=utf-8",
        "content-disposition": 'attachment; filename="not-brought-in.csv"',
        "cache-control": "no-store",
      },
    }),
);
export const PATCH = api<Params>(async ({ request, context, params }) =>
  changeFile(context, params.id, params.file, await readBody(request, input)),
);
export const DELETE = api<Params>(async ({ context, params }) => removeFile(context, params.id, params.file));
