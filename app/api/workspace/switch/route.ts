import { z } from "zod";
import { readSession } from "@/lib/access/context";
import { systemDb } from "@/lib/db";
import { ApiError, forbidden, notFound, openApi, readBody } from "@/lib/http/api";

/**
 * Moves this session to another workspace of the same person. Open to every session, because someone whom one
 * workspace refuses must still get to the other one.
 */
export const POST = openApi(async ({ request }) => {
  const { workspaceId } = await readBody(request, z.object({ workspaceId: z.string().max(60) }));
  const session = await readSession();
  if (!session) throw new ApiError(401, "signed_out", "Sign in first.");
  const acting = session.actingAsId !== null && session.actingUntil !== null && session.actingUntil > new Date();
  if (acting || (session.onlyWorkspaceId && session.onlyWorkspaceId !== workspaceId))
    throw forbidden("This session is for one workspace only.");
  const member = await systemDb().membership.findFirst({ where: { userId: session.userId, workspaceId, deactivatedAt: null } });
  if (!member) throw notFound("This workspace");
  await systemDb().session.update({ where: { id: session.id }, data: { workspaceId } });
});
