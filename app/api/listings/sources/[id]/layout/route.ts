import { api } from "@/lib/http/api";
import { readLayout } from "@/lib/listings/sources";

export const GET = api<{ id: string }>(({ request, context, params }) =>
  readLayout(context, params.id, new URL(request.url).searchParams.get("list")?.slice(0, 300) || undefined),
);
