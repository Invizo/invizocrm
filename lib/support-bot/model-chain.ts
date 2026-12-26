import { noteRefused, noteWorked } from "@/lib/integrations/health";
import { askAnthropic } from "@/lib/ai/anthropic";
import { chatJson } from "@/lib/ai/chat-json";
import { ModelError, type ModelCall, type ModelTools } from "@/lib/ai/model";
import { readyProviders, type Provider } from "@/lib/ai/providers";
import { scriptedCall } from "@/lib/demo/assistant";
import { outsideFetch } from "@/lib/security/outside";
import { settings } from "@/lib/settings/env";

/** A provider that could not be reached or refused the request is tried last for this long. */
const REST_MS = 5 * 60_000;
/** No provider is waited for longer than this unless the caller asks, and a visitor is not kept past the total. */
const EACH_MS = 20_000;
const TOTAL_MS = 45_000;

const resting = new Map<string, number>();

export type FailoverDeps = {
  fetchImpl?: typeof fetch;
  log?: (message: string) => void;
  now?: () => number;
  cooling?: Map<string, number>;
  eachMs?: number;
  totalMs?: number;
  /** Told when a provider answered, and when it refused the saved key. */
  health?: { worked: (providerId: string) => Promise<void>; refused: (providerId: string) => Promise<void> };
};

/** Asks the providers in order until one answers. */
export function failoverCall(providers: Provider[], deps: FailoverDeps = {}): ModelCall {
  const now = deps.now ?? Date.now;
  const cooling = deps.cooling ?? resting;
  const log = deps.log ?? ((message: string) => console.error(message));
  const fetchImpl = deps.fetchImpl ?? (outsideFetch as typeof fetch);

  return async (request) => {
    const isResting = (provider: Provider) => (cooling.get(provider.id) ?? 0) > now();
    const order = [...providers.filter((provider) => !isResting(provider)), ...providers.filter(isResting)];
    const started = now();
    const timeLeft = () => (deps.totalMs ?? TOTAL_MS) - (now() - started);
    const work = request.tools && remember(request.tools, log);
    let last: unknown = new ModelError("No AI provider is configured");

    for (const provider of order) {
      if (order.length > 1 && timeLeft() < 3_000) break;
      const { id, name, apiKey, model, baseUrl, formats, extraBody } = provider;
      const each = deps.eachMs ?? EACH_MS;
      const ask = {
        ...request,
        ...work?.goOn(request),
        apiKey,
        model,
        baseUrl,
        fetchImpl,
        timeoutMs: order.length > 1 ? Math.min(each, timeLeft()) : each,
        ...(work ? { timeLeft } : {}),
      };
      try {
        const answer =
          provider.kind === "anthropic"
            ? await askAnthropic(ask)
            : await chatJson({ ...ask, formats, extraBody, temperature: 0 });
        cooling.delete(id);
        await deps.health?.worked(id);
        return answer;
      } catch (error) {
        last = error;
        const answered = error instanceof ModelError && error.usage.inputTokens + error.usage.outputTokens > 0;
        if (!answered) cooling.set(id, now() + REST_MS);
        if (error instanceof ModelError && (error.status === 401 || error.status === 403)) await deps.health?.refused(id);
        // Some providers quote the key back in the error.
        log(`[support-bot] ${name} failed: ${(error as Error).message.split(apiKey).join("***")}`);
      }
    }
    throw last;
  };
}

/**
 * The look-ups of one answer. What one provider had done before it failed is told to the next one and is not done
 * again, so a viewing is not booked twice because a model stopped halfway.
 */
function remember(tools: ModelTools, log: (message: string) => void) {
  const done: Array<{ name: string; input: string; result: string }> = [];
  const run = async (name: string, input: unknown) => {
    const text = JSON.stringify(input) ?? "";
    const before = done.find((call) => call.name === name && call.input === text);
    if (before) return before.result;
    if (done.length >= tools.most) return "No more look-ups for this message. Answer with what you have.";
    let result: string;
    try {
      result = await tools.run(name, input);
    } catch (error) {
      log(`[support-bot] ${name} failed: ${(error as Error).message}`);
      result = "This did not work. Say that it cannot be done right now and offer a person. Do not try it again.";
    }
    done.push({ name, input: text, result });
    return result;
  };
  return {
    goOn: ({ system, user }: { system: string; user: string }) => ({
      tools: { ...tools, run },
      ...(done.length
        ? {
            system: `${system}\n<already_done> lists what you already looked up or did for this message. Do not do it again.`,
            user: `${user}\n<already_done>\n${done.map((call) => `${call.name} ${call.input}\n${call.result}`).join("\n\n")}\n</already_done>`,
          }
        : {}),
    }),
  };
}

/** Null when the workspace has no provider or has not agreed to using one. */
export async function supportBotModelCall(workspaceId: string, deps: FailoverDeps = {}): Promise<ModelCall | null> {
  if (settings().DEMO_MODE) return scriptedCall(workspaceId);
  const providers = await readyProviders(workspaceId);
  return providers.length ? failoverCall(providers, { health: providerHealth(workspaceId), ...deps }) : null;
}

/** What the Integrations page learns from the calls: each provider has its own line. */
export const providerHealth = (workspaceId: string): NonNullable<FailoverDeps["health"]> => ({
  worked: (providerId) => noteWorked(workspaceId, `ai:${providerId}`),
  refused: (providerId) => noteRefused(workspaceId, `ai:${providerId}`),
});
