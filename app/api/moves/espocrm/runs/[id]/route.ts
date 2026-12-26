import { z } from "zod";
import { api, readBody } from "@/lib/http/api";
import { changeRun, problemsOf } from "@/lib/moves/espocrm/connection";
import { csvLine } from "@/lib/records/csv";

type Params = { id: string };
const input = z.object({ action: z.enum(["stop", "continue"]) });

export const PATCH = api<Params>(async ({ request, context, params }) =>
  changeRun(context, params.id, (await readBody(request, input)).action),
);

/** The list of what did not come over, as a table. */
export const GET = api<Params>(async ({ context, params }) => {
  const rows = await problemsOf(context, params.id);
  const text = [
    csvLine(["type", "id", "name", "reason"]),
    ...rows.map((row) => csvLine([row.type, row.id, row.name, row.reason])),
  ];
  return new Response(`\uFEFF${text.join("\r\n")}`, {
    headers: {
      "content-type": "text/csv; charset=utf-8",
      "content-disposition": 'attachment; filename="espocrm-not-taken-over.csv"',
      "cache-control": "private, no-store",
    },
  });
});
