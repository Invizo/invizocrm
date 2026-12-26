import { requireSettings } from "@/lib/access/require";
import { readSignIns } from "@/lib/auth/log";
import { api } from "@/lib/http/api";

export const GET = api(async ({ request, context }) => {
  requireSettings(context, "signIn");
  const query = new URL(request.url).searchParams;
  return readSignIns(context.db, {
    personId: query.get("person") ?? undefined,
    failed: query.has("failed"),
    before: query.get("before") ?? undefined,
  });
});
