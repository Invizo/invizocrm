import { listCalls } from "@/lib/apps/connections";
import { api } from "@/lib/http/api";

export const GET = api<{ id: string }>(async ({ context, params }) => listCalls(context, params.id));
