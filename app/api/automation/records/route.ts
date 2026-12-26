import { z } from "zod";
import { recordsToTry } from "@/lib/automation/store";
import { RULE_TYPES } from "@/lib/automation/types";
import { api } from "@/lib/http/api";

export const GET = api(({ request, context }) =>
  recordsToTry(context, z.enum(RULE_TYPES).catch("lead").parse(new URL(request.url).searchParams.get("type"))),
);
