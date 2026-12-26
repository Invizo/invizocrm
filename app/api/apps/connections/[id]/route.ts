import { endConnection } from "@/lib/apps/connections";
import { api } from "@/lib/http/api";

/** Ends a connection. Its key or sign-in stops at the next call. */
export const DELETE = api<{ id: string }>(async ({ context, params }) => {
  await endConnection(context, params.id);
});
