import { requireSettings } from "@/lib/access/require";
import { readHistory } from "@/lib/history/read";
import { api } from "@/lib/http/api";

export const GET = api(async ({ request, context }) => {
  requireSettings(context, "history");
  const query = new URL(request.url).searchParams;
  return readHistory(context.db, context.access, {
    recordType: query.get("type") ?? undefined,
    actorId: query.get("person") ?? undefined,
    before: query.get("before") ?? undefined,
  });
});
