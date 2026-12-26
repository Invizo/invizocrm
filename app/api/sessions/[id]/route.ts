import { requireSettings } from "@/lib/access/require";
import { endSession, endSessionAsAdmin } from "@/lib/auth/sessions";
import { api, forbidden } from "@/lib/http/api";

export const DELETE = api<{ id: string }>(async ({ request, context, params }) => {
  if (new URL(request.url).searchParams.has("everyone")) {
    requireSettings(context, "signIn");
    return endSessionAsAdmin(context, params.id);
  }
  if (context.acting) throw forbidden();
  await endSession({ userId: context.user.id }, params.id);
});
