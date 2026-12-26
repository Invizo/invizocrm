import type { ModelCall } from "@/lib/ai/model";
import { addProvider } from "@/lib/ai/providers";
import { systemDb } from "@/lib/db";

/** An AI provider with a made-up key, and the agreement to use it. Nothing is ever sent: tests pass their own model call. */
export async function giveProvider(workspaceId: string) {
  await addProvider(workspaceId, { kind: "anthropic", model: "stand-in", apiKey: "sk-test-1234567890" });
  await allowAi(workspaceId, true);
}

export async function allowAi(workspaceId: string, agreed: boolean) {
  await systemDb().workspace.update({ where: { id: workspaceId }, data: { aiConsentAt: agreed ? new Date() : null } });
}

/** What a chatbot reply looks like to the caller. A test names only what it is about. */
export function said(reply: Record<string, unknown> | string) {
  const given = typeof reply === "string" ? { answer: reply } : reply;
  return { kind: "answer", used_sources: [1], confidence: 0.9, declined_contact: false, ...given };
}

type Input = Record<string, unknown>;
export type Turn = {
  /** The tools it uses, in order. An input may depend on what the earlier tools answered. */
  use?: [name: string, input: Input | ((told: string[]) => Input)][];
  /** May depend on what the tools answered and on everything it was sent. */
  say?: Input | string | ((told: string[], user: string) => Input | string);
  /** The provider stops answering after the tools ran. */
  fail?: true;
};

/**
 * A stand-in for the model with one turn for each question. `seen` keeps what it was sent, which tools it was offered and
 * what they answered. A question more than the test expected is an error.
 */
export function standIn(...turns: Turn[]) {
  const seen: { system: string; user: string; offered: string[]; told: string[] }[] = [];
  const call = (async (request) => {
    const turn = turns[seen.length];
    if (!turn) throw new Error("The model was asked more often than the test expected");
    const told: string[] = [];
    seen.push({ system: request.system, user: request.user, offered: request.tools?.list.map(({ name }) => name) ?? [], told });
    for (const [name, input] of turn.use ?? [])
      told.push(await request.tools!.run(name, typeof input === "function" ? input(told) : input));
    if (turn.fail) throw new Error("The provider is down");
    const reply = typeof turn.say === "function" ? turn.say(told, request.user) : (turn.say ?? "Done.");
    return { data: request.schema.parse(said(reply)), usage: { inputTokens: 1, outputTokens: 1 }, model: "stand-in" };
  }) as ModelCall;
  return Object.assign(call, { seen });
}
