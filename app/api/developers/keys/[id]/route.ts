import { revokeApiKey } from "@/lib/api/keys";
import { api } from "@/lib/http/api";

export const DELETE = api<{ id: string }>(async ({ context, params }) => {
  await revokeApiKey(context, params.id);
});
