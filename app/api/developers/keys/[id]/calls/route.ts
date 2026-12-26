import { listApiCalls } from "@/lib/api/keys";
import { api } from "@/lib/http/api";

export const GET = api<{ id: string }>(async ({ context, params }) => ({ calls: await listApiCalls(context, params.id) }));
