import { api } from "@/lib/http/api";
import { tryMove } from "@/lib/moves/moves";

export const POST = api<{ id: string }>(async ({ context, params }) => tryMove(context, params.id));
