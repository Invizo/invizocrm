import { readSession } from "@/lib/access/context";
import { requireSettings } from "@/lib/access/require";
import { listSessions } from "@/lib/auth/sessions";
import { api, forbidden } from "@/lib/http/api";

/** The person's own sessions, or with ?everyone=1 those of the workspace for admins. */
export const GET = api(async ({ request, context }) => {
  const session = (await readSession())!;
  if (new URL(request.url).searchParams.has("everyone")) {
    requireSettings(context, "signIn");
    return { sessions: await listSessions({ workspaceId: context.workspaceId }, session.id) };
  }
  if (context.acting) throw forbidden();
  return { sessions: await listSessions({ userId: session.userId }, session.id) };
});
