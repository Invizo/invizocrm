import { api, readBody } from "@/lib/http/api";
import { answerInput, saveAnswer } from "@/lib/intake/connections";

export const PUT = api(async ({ request, context }) => saveAnswer(context, await readBody(request, answerInput)));
