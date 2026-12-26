import { api, readBody } from "@/lib/http/api";
import { dropMailbox, mailboxInput, saveMailbox } from "@/lib/intake/connections";

export const PUT = api(async ({ request, context }) => saveMailbox(context, await readBody(request, mailboxInput)));
export const DELETE = api(({ context }) => dropMailbox(context));
