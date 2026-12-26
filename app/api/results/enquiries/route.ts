import { api } from "@/lib/http/api";
import { enquiryResults, resultsQuery } from "@/lib/results/results";
import { viewerOf } from "@/lib/results/scope";

export const GET = api(async ({ request, context }) => {
  const query = resultsQuery.parse(Object.fromEntries(new URL(request.url).searchParams));
  return enquiryResults({ ...context, ...(await viewerOf(context)) }, query);
});
