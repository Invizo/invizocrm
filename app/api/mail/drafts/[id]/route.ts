import { api, readBody } from "@/lib/http/api";
import { changeDraft, deleteDraft, draftChange, readDraft } from "@/lib/mailbox/drafts";

type Params = { id: string };

export const GET = api<Params>(({ context, params }) => readDraft(context, params.id));
export const PATCH = api<Params>(async ({ request, context, params }) =>
  changeDraft(context, params.id, await readBody(request, draftChange)),
);
export const DELETE = api<Params>(async ({ context, params }) => {
  await deleteDraft(context, params.id);
});
