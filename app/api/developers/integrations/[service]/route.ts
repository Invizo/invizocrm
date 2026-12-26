import { api } from "@/lib/http/api";
import { disconnectService } from "@/lib/integrations/services";

/** Disconnects a service: what the workspace saved for it is deleted. */
export const DELETE = api<{ service: string }>(async ({ context, params }) => {
  await disconnectService(context, params.service);
});
