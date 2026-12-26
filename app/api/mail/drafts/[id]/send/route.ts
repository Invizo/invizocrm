import { api, readBody } from "@/lib/http/api";
import { sendDraft, sendInput, undoSend } from "@/lib/mailbox/drafts";

type Params = { id: string };

export const POST = api<Params>(async ({ request, context, params }) =>
  sendDraft(context, params.id, await readBody(request, sendInput)),
);
/** Takes it back while it has not gone out. */
export const DELETE = api<Params>(({ context, params }) => undoSend(context, params.id));
