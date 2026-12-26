import { requireSettings } from "@/lib/access/require";
import { api, readBody } from "@/lib/http/api";
import { leadRulesInput, readLeadRules, saveLeadRules } from "@/lib/records/leads";

export const GET = api(async ({ context }) => {
  requireSettings(context, "records");
  return readLeadRules(context);
});

export const PUT = api(async ({ request, context }) => {
  requireSettings(context, "records");
  await saveLeadRules(context, await readBody(request, leadRulesInput));
});
