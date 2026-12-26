import { deleteRule, saveRule } from "@/lib/automation/store";
import { ruleInput } from "@/lib/automation/types";
import { api, readBody } from "@/lib/http/api";

type Params = { id: string };

export const PUT = api<Params>(async ({ request, context, params }) =>
  saveRule(context, params.id, await readBody(request, ruleInput)),
);

export const DELETE = api<Params>(({ context, params }) => deleteRule(context, params.id));
