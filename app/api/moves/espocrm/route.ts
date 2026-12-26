import { api } from "@/lib/http/api";
import { readEspo } from "@/lib/moves/espocrm/connection";

export const GET = api(async ({ context }) => readEspo(context));
