import { z } from "zod";
import { readSession } from "@/lib/access/context";
import { requireSettings } from "@/lib/access/require";
import { logInAs } from "@/lib/auth/acting";
import { api, readBody } from "@/lib/http/api";

export const POST = api<{ userId: string }>(async ({ request, context, params }) => {
  requireSettings(context, "people");
  const { password } = await readBody(request, z.object({ password: z.string().min(1, "Enter your password.").max(500) }));
  await logInAs(context, (await readSession())!, params.userId, password);
});
