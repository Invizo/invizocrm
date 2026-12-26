import { readSession } from "@/lib/access/context";
import { createKey, keyInput, listConnections, mayConnect, readAppAccess } from "@/lib/apps/connections";
import { api, readBody } from "@/lib/http/api";

/** The person's own connections. With `?all=1` an admin sees everyone's. */
export const GET = api(async ({ request, context }) => {
  const all = new URL(request.url).searchParams.get("all") === "1";
  const access = await readAppAccess(context.workspaceId);
  return {
    allowed: access.allowed,
    mayConnect: await mayConnect(context, access),
    connections: await listConnections(context, { all }),
  };
});

/** A new named key. This answer is the only place it ever appears. */
export const POST = api(async ({ request, context }) => {
  const input = await readBody(request, keyInput);
  return createKey(context, input, { method: (await readSession())?.method });
});
