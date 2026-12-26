import { api, readBody } from "@/lib/http/api";
import { definitionFromPath, viewInput } from "@/lib/records/requests";
import { listViews, saveView } from "@/lib/records/views";

export const GET = api<{ type: string }>(async ({ context, params }) => ({
  views: await listViews(context, definitionFromPath(params.type)),
}));

export const POST = api<{ type: string }>(async ({ request, context, params }) => {
  const { name, state } = await readBody(request, viewInput);
  return { id: await saveView(context, definitionFromPath(params.type), name, state) };
});
