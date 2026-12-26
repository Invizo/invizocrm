import { api } from "@/lib/http/api";
import { readMoves, startMove } from "@/lib/moves/moves";

export const GET = api(async ({ context }) => readMoves(context));
export const POST = api(async ({ context }) => startMove(context));
