import { syncSoon } from "@/lib/calendar/outside/accounts";
import { api } from "@/lib/http/api";

export const POST = api(async ({ context }) => syncSoon(context.workspaceId, [context.access.userId]));
