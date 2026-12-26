import { api, notFound } from "@/lib/http/api";
import { listMatches } from "@/lib/properties/matches";

export const GET = api<{ type: string; id: string }>(async ({ context, params }) => {
  if (params.type !== "requests" && params.type !== "properties") throw notFound("This page");
  return { matches: await listMatches(context, params.type, params.id) };
});
