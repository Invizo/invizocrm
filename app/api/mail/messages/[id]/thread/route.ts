import { api } from "@/lib/http/api";
import { readThread } from "@/lib/mailbox/read";

export const GET = api<{ id: string }>(({ context, params }) => readThread(context, params.id));
