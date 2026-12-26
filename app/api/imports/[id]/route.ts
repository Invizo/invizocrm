import { api } from "@/lib/http/api";
import { refusedCsv } from "@/lib/records/import";

/** The rows that were not imported, to correct and import again. */
export const GET = api<{ id: string }>(
  async ({ context, params }) =>
    new Response(`\uFEFF${await refusedCsv(context, params.id)}`, {
      headers: {
        "content-type": "text/csv; charset=utf-8",
        "content-disposition": 'attachment; filename="not-imported.csv"',
        "cache-control": "no-store",
      },
    }),
);
