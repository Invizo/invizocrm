import { readRun, retryRun } from "@/lib/automation/store";
import { api } from "@/lib/http/api";

type Params = { id: string };

export const GET = api<Params>(({ context, params }) => readRun(context, params.id));

/** Tries the failed step again. */
export const POST = api<Params>(({ context, params }) => retryRun(context, params.id));
