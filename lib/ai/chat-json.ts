/**
 * One question to an OpenAI-compatible model, answered as JSON. Tries `response_format: json_schema` (strict), then
 * `json_object`, then a plain request when the provider answers 400, checks the result and returns the token use.
 * Also asks once more without `temperature` when a model refuses it. With `tools` the model may call them first.
 */
import type { z } from "zod";
import { ModelError, readAnswer, waitFor, type ModelAnswer, type ModelRequest } from "@/lib/ai/model";

export const OPENAI_CHAT_URL = "https://api.openai.com/v1/chat/completions";

const TIMEOUT_MS = 48_000;

export type ChatJsonFormat = "json_schema" | "json_object" | "plain";

type ToolCall = { id: string; function: { name: string; arguments: string } };
type Reply = {
  model?: string;
  usage?: { prompt_tokens?: number; completion_tokens?: number };
  choices?: Array<{ message?: { content?: string | null; tool_calls?: ToolCall[] } }>;
};

export async function chatJson<S extends z.ZodTypeAny>(
  opts: ModelRequest<S> & {
    apiKey: string;
    model: string;
    /** Another OpenAI-compatible API, up to and including its version segment. Defaults to OpenAI. */
    baseUrl?: string;
    /** The reply formats to try, best first, for providers that lack some. */
    formats?: ChatJsonFormat[];
    /** Provider-specific fields added to the request. */
    extraBody?: Record<string, unknown>;
    temperature?: number;
    fetchImpl?: typeof fetch;
    timeoutMs?: number;
    /** What is left for the whole answer, over all its requests. */
    timeLeft?: () => number;
  },
): Promise<ModelAnswer<S> & { format: ChatJsonFormat }> {
  const doFetch = opts.fetchImpl ?? fetch;
  const formats: ChatJsonFormat[] = opts.formats ?? ["json_schema", "json_object", "plain"];
  const { tools } = opts;
  const url = opts.baseUrl ? `${opts.baseUrl.replace(/\/+$/, "")}/chat/completions` : OPENAI_CHAT_URL;
  const usage = { inputTokens: 0, outputTokens: 0 };
  const talk: unknown[] = [{ role: "user", content: opts.user }];
  let temperature = opts.temperature;
  let lastError = "";
  let round = 0;

  for (let i = 0; i < formats.length;) {
    const format = formats[i];
    const body: Record<string, unknown> = {
      model: opts.model,
      messages: [
        // Only json_schema tells the model the shape; otherwise it has to be written out.
        {
          role: "system",
          content:
            format === "json_schema"
              ? opts.system
              : `${opts.system}\n\nReply with a single JSON object only, no prose, matching this JSON Schema:\n${JSON.stringify(opts.jsonSchema.schema)}`,
        },
        ...talk,
      ],
      ...(temperature === undefined ? {} : { temperature }),
      ...opts.extraBody,
    };
    if (tools?.list.length) {
      body.tools = tools.list.map((tool) => ({
        type: "function",
        function: { name: tool.name, description: tool.description, parameters: tool.schema },
      }));
      if (round >= tools.most) body.tool_choice = "none";
    }
    if (format === "json_schema")
      body.response_format = {
        type: "json_schema",
        json_schema: { name: opts.jsonSchema.name, strict: true, schema: opts.jsonSchema.schema },
      };
    if (format === "json_object") body.response_format = { type: "json_object" };

    const wait = waitFor(opts.timeoutMs ?? TIMEOUT_MS, opts.timeLeft, usage);
    let res: Response;
    try {
      res = await doFetch(url, {
        method: "POST",
        headers: { authorization: `Bearer ${opts.apiKey}`, "content-type": "application/json" },
        body: JSON.stringify(body),
        signal: AbortSignal.timeout(wait),
      });
    } catch (error) {
      const name = (error as { name?: string } | null)?.name;
      if (name === "TimeoutError" || name === "AbortError")
        throw new ModelError(`The model request timed out after ${Math.round(wait / 1000)}s`, usage, undefined, true);
      throw new ModelError(`The model request failed: ${(error as Error).message}`, usage, undefined, true);
    }

    if (res.status === 400) {
      lastError = (await res.text().catch(() => "")).slice(0, 300);
      if (temperature !== undefined && /temperature/i.test(lastError)) {
        temperature = undefined;
        continue;
      }
      i += 1;
      continue;
    }
    if (!res.ok)
      throw new ModelError(
        `The model returned HTTP ${res.status}: ${(await res.text().catch(() => "")).slice(0, 300)}`,
        usage,
        res.status,
      );

    const payload = (await res.json()) as Reply;
    usage.inputTokens += payload.usage?.prompt_tokens ?? 0;
    usage.outputTokens += payload.usage?.completion_tokens ?? 0;
    const message = payload.choices?.[0]?.message;

    if (tools && message?.tool_calls?.length && round < tools.most) {
      round += 1;
      talk.push({ role: "assistant", ...message });
      for (const call of message.tool_calls)
        talk.push({
          role: "tool",
          tool_call_id: call.id,
          content: await tools.run(call.function.name, readInput(call.function.arguments)),
        });
      continue;
    }

    const data = readAnswer(message?.content ?? "", opts.schema, usage);
    return { data, usage, model: payload.model ?? opts.model, format };
  }
  throw new ModelError(`The model rejected every response format (HTTP 400): ${lastError}`, usage, 400);
}

function readInput(text: string): unknown {
  try {
    return JSON.parse(text || "{}");
  } catch {
    return text;
  }
}
