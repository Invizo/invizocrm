import { api } from "@/lib/http/api";
import { readMatching, removeMatching } from "@/lib/moves/moves";

export const GET = api<{ id: string }>(async ({ context, params }) => {
  const found = await readMatching(context, params.id);
  return new Response(JSON.stringify(found, null, 2), {
    headers: {
      "content-type": "application/json",
      "content-disposition": 'attachment; filename="matching.json"',
      "cache-control": "no-store",
    },
  });
});
export const DELETE = api<{ id: string }>(async ({ context, params }) => removeMatching(context, params.id));
