import { api } from "@/lib/http/api";
import { definitionFromPath } from "@/lib/records/requests";
import { TIMELINE_KINDS, readTimeline } from "@/lib/records/timeline";
import { supportMember } from "@/lib/support/access";

export const GET = api<{ type: string; id: string }>(async ({ request, context, params }) => {
  const query = new URL(request.url).searchParams;
  const kind = TIMELINE_KINDS.find((entry) => entry === query.get("kind"));
  const support = (await supportMember(context))?.permissions ?? null;
  return readTimeline(context, definitionFromPath(params.type), params.id, query.get("before") || undefined, kind, support);
});
