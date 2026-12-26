import { api } from "@/lib/http/api";
import { deleteView } from "@/lib/records/views";

export const DELETE = api<{ type: string; view: string }>(async ({ context, params }) => {
  await deleteView(context, params.view);
});
