import { removeApp } from "@/lib/apps/agree";
import { api } from "@/lib/http/api";

/** Removes a registered app. What people agreed with it ends at once. */
export const DELETE = api<{ clientId: string }>(async ({ context, params }) => {
  await removeApp(context, params.clientId);
});
