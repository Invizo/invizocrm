import { listRuns } from "@/lib/automation/store";
import { api } from "@/lib/http/api";

export const GET = api(({ request, context }) => {
  const find = new URL(request.url).searchParams;
  const before = find.get("before");
  return listRuns(context, {
    ruleId: find.get("rule") || undefined,
    before: before && !Number.isNaN(Date.parse(before)) ? before : undefined,
  });
});
