import { createRule, listRules } from "@/lib/automation/store";
import { ruleInput } from "@/lib/automation/types";
import { api, readBody } from "@/lib/http/api";

export const GET = api(({ context }) => listRules(context));

export const POST = api(async ({ request, context }) => createRule(context, await readBody(request, ruleInput)));
