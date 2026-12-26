import { z } from "zod";
import { acceptInvitation } from "@/lib/auth/join";
import { openApi, readBody } from "@/lib/http/api";
import { callerAddress, limitUse } from "@/lib/security/rate-limit";

export const POST = openApi(async ({ request }) => {
  await limitUse(`invitation:${callerAddress(request)}`, 20, 900);
  return acceptInvitation(
    await readBody(
      request,
      z.object({ token: z.string().max(200), name: z.string().trim().max(120).optional(), password: z.string().max(200) }),
    ),
  );
});
