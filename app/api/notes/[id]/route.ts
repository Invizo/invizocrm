import { api } from "@/lib/http/api";
import { deleteNote } from "@/lib/records/timeline";

export const DELETE = api<{ id: string }>(async ({ context, params }) => {
  await deleteNote(context, params.id);
});
