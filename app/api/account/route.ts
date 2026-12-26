import { z } from "zod";
import { systemDb } from "@/lib/db";
import { api, forbidden, readBody } from "@/lib/http/api";

export const PATCH = api(async ({ request, context }) => {
  if (context.accountLocked) throw forbidden("This account is managed elsewhere.");
  const { name } = await readBody(request, z.object({ name: z.string().trim().min(1, "Enter your name.").max(120) }));
  await systemDb().user.update({ where: { id: context.user.id }, data: { name } });
});
