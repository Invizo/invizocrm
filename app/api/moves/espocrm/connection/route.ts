import { api, readBody } from "@/lib/http/api";
import { checkAgain, connect, connectInput, disconnect } from "@/lib/moves/espocrm/connection";

export const PUT = api(async ({ request, context }) => connect(context, await readBody(request, connectInput)));
export const POST = api(async ({ context }) => checkAgain(context));
export const DELETE = api(async ({ context }) => disconnect(context));
