import { api } from "@/lib/http/api";
import { runMove } from "@/lib/moves/moves";

export const POST = api<{ id: string }>(async ({ context, params }) => runMove(context, params.id));
