import { api } from "@/lib/http/api";
import { finishDraftFile, removeDraftFile } from "@/lib/mailbox/drafts";

type Params = { id: string; file: string };

/** The browser finished sending the bytes. */
export const POST = api<Params>(async ({ context, params }) => {
  await finishDraftFile(context, params.id, params.file);
});
export const DELETE = api<Params>(async ({ context, params }) => {
  await removeDraftFile(context, params.id, params.file);
});
