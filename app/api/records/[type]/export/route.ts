import { api } from "@/lib/http/api";
import { exportRecords } from "@/lib/records/engine";
import { definitionFromPath, listQueryOf } from "@/lib/records/requests";

export const GET = api<{ type: string }>(async ({ request, context, params }) => {
  const definition = definitionFromPath(params.type);
  const ids = new URL(request.url).searchParams.get("ids")?.split(",").slice(0, 500);
  const csv = await exportRecords(context, definition, { ...listQueryOf(request.url), ids });
  return new Response(`\uFEFF${csv}`, {
    headers: {
      "content-type": "text/csv; charset=utf-8",
      "content-disposition": `attachment; filename="${definition.slug}.csv"`,
      "cache-control": "no-store",
    },
  });
});
