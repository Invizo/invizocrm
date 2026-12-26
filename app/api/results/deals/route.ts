import { api } from "@/lib/http/api";
import { dealResults, resultsQuery } from "@/lib/results/results";
import { viewerOf } from "@/lib/results/scope";

export const GET = api(async ({ request, context }) =>
  dealResults(await viewerOf(context), resultsQuery.parse(Object.fromEntries(new URL(request.url).searchParams))),
);
