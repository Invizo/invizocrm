import { api } from "@/lib/http/api";
import { listServices } from "@/lib/integrations/services";

/** Every outside service with its state. No key, password or full address is part of the answer. */
export const GET = api(async ({ context }) => ({ services: await listServices(context) }));
