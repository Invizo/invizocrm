import { api, readBody } from "@/lib/http/api";
import { addDraftFile, draftUpload } from "@/lib/mailbox/drafts";

export const POST = api<{ id: string }>(async ({ request, context, params }) =>
  addDraftFile(context, params.id, await readBody(request, draftUpload)),
);
