import { api, readBody } from "@/lib/http/api";
import { createDraft, listDrafts, newDraft } from "@/lib/mailbox/drafts";

export const GET = api(({ context }) => listDrafts(context));
export const POST = api(async ({ request, context }) => createDraft(context, await readBody(request, newDraft)));
