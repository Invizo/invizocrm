import { z } from "zod";
import { requestSignUp } from "@/lib/auth/join";
import { normalEmail } from "@/lib/auth/tokens";
import { openApi, readBody } from "@/lib/http/api";
import { callerAddress, limitUse } from "@/lib/security/rate-limit";

export const POST = openApi(async ({ request }) => {
  const { email } = await readBody(request, z.object({ email: z.email("Enter an email address.") }));
  await limitUse(`sign-up:${callerAddress(request)}`, 20, 900);
  await limitUse(`sign-up:${normalEmail(email)}`, 3, 900);
  await requestSignUp(email);
});
