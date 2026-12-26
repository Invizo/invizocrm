import { z } from "zod";
import { mayCreate, levelOf } from "@/lib/access/permissions";
import { api, forbidden, readBody } from "@/lib/http/api";
import { findPosition } from "@/lib/properties/position";
import { limitUse } from "@/lib/security/rate-limit";

const input = z.object({ address: z.string().trim().min(3, "Enter the address first.").max(300) });

export const POST = api(async ({ request, context }) => {
  const { access } = context;
  if (!mayCreate(access, "property") && levelOf(access, "property", "edit") === "no") throw forbidden();
  await limitUse(`position:${context.workspaceId}`, 60, 60);
  return findPosition((await readBody(request, input)).address);
});
