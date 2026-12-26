import { z } from "zod";
import { tryRule } from "@/lib/automation/store";
import { ruleInput } from "@/lib/automation/types";
import { api, readBody } from "@/lib/http/api";

const input = z.object({
  rule: ruleInput,
  ruleId: z.string().max(60).nullable(),
  recordId: z.string().min(1, "Choose a record.").max(60),
});

export const POST = api(async ({ request, context }) => tryRule(context, await readBody(request, input)));
