import { endAllConnections } from "@/lib/apps/connections";
import { api } from "@/lib/http/api";

/** Ends every open connection of the workspace. */
export const POST = api(async ({ context }) => ({ ended: await endAllConnections(context) }));
