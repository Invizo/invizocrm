import { requireSettings } from "@/lib/access/require";
import { api } from "@/lib/http/api";
import { explainAccess } from "@/lib/workspace/people";

export const GET = api<{ userId: string }>(async ({ context, params }) => {
  if (params.userId !== context.user.id) requireSettings(context, "people");
  return explainAccess(context, params.userId);
});
