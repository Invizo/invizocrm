import { api } from "@/lib/http/api";
import { undoMove } from "@/lib/moves/moves";

export const POST = api<{ id: string }>(async ({ context, params }) => undoMove(context, params.id));
