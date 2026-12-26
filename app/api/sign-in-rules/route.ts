import { readSession } from "@/lib/access/context";
import { requireSettings } from "@/lib/access/require";
import { rulesInput, rulesOf, saveRules } from "@/lib/auth/rules";
import { api, readBody } from "@/lib/http/api";

export const GET = api(async ({ context }) => {
  requireSettings(context, "signIn");
  const rules = rulesInput.parse(rulesOf(await context.db.signInRules.findFirst()));
  return { rules, address: (await readSession())!.address };
});

export const PUT = api(async ({ request, context }) => {
  requireSettings(context, "signIn");
  await saveRules(context, await readBody(request, rulesInput), (await readSession())!.address);
});
