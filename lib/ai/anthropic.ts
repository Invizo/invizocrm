import Anthropic from "@anthropic-ai/sdk";
import { transformJSONSchema } from "@anthropic-ai/sdk/lib/transform-json-schema";
import type { z } from "zod";
import { ModelError, readAnswer, waitFor, type ModelAnswer, type ModelRequest } from "@/lib/ai/model";

/** Room for the thinking of the model and the answer after it. The time limit ends a request long before this does. */
const MOST_TOKENS = 16_000;

/** The same question as `chatJson`, asked through Anthropic's own library. */
export async function askAnthropic<S extends z.ZodTypeAny>(
  opts: ModelRequest<S> & {
    apiKey: string;
    model: string;
    baseUrl?: string;
    fetchImpl?: typeof fetch;
    timeoutMs: number;
    timeLeft?: () => number;
  },
): Promise<ModelAnswer<S>> {
  const { tools } = opts;
  // Everything the library would otherwise read from the server's environment is given here. The next provider is the
  // retry, so it makes none of its own.
  const client = new Anthropic({
    apiKey: opts.apiKey,
    authToken: null,
    baseURL: opts.baseUrl ?? "https://api.anthropic.com",
    maxRetries: 0,
    logLevel: "off",
    ...(opts.fetchImpl ? { fetch: opts.fetchImpl } : {}),
  });
  const usage = { inputTokens: 0, outputTokens: 0 };
  const talk: Anthropic.MessageParam[] = [{ role: "user", content: opts.user }];
  const format = { type: "json_schema" as const, schema: transformJSONSchema(opts.jsonSchema.schema) };
  let effort: "low" | undefined = "low";

  for (let round = 0; ;) {
    const wait = waitFor(opts.timeoutMs, opts.timeLeft, usage);
    let reply: Anthropic.Message;
    try {
      reply = await client.messages.create(
        {
          model: opts.model,
          max_tokens: MOST_TOKENS,
          system: opts.system,
          messages: talk,
          output_config: { ...(effort ? { effort } : {}), format },
          ...(tools?.list.length
            ? {
                tools: tools.list.map((tool) => ({
                  name: tool.name,
                  description: tool.description,
                  input_schema: tool.schema as Anthropic.Tool.InputSchema,
                })),
                tool_choice: { type: round < tools.most ? ("auto" as const) : ("none" as const) },
              }
            : {}),
        },
        { timeout: wait },
      );
    } catch (error) {
      if (effort && error instanceof Anthropic.BadRequestError && /effort/i.test(error.message)) {
        effort = undefined;
        continue;
      }
      throw asModelError(error, usage, wait);
    }
    usage.inputTokens +=
      reply.usage.input_tokens + (reply.usage.cache_read_input_tokens ?? 0) + (reply.usage.cache_creation_input_tokens ?? 0);
    usage.outputTokens += reply.usage.output_tokens;

    if (reply.stop_reason === "tool_use" && tools && round < tools.most) {
      round += 1;
      talk.push({ role: "assistant", content: reply.content });
      const results: Anthropic.ToolResultBlockParam[] = [];
      for (const block of reply.content)
        if (block.type === "tool_use")
          results.push({ type: "tool_result", tool_use_id: block.id, content: await tools.run(block.name, block.input) });
      talk.push({ role: "user", content: results });
      continue;
    }
    // A declined, cut off or unfinished reply arrives as a normal one, so the reason is checked before the text is read.
    if (reply.stop_reason !== "end_turn") throw new ModelError(`The model stopped early: ${reply.stop_reason}`, usage);
    const text = reply.content.map((block) => (block.type === "text" ? block.text : "")).join("");
    return { data: readAnswer(text, opts.schema, usage), usage, model: reply.model };
  }
}

function asModelError(error: unknown, usage: ModelError["usage"], wait: number) {
  if (error instanceof Anthropic.APIConnectionTimeoutError)
    return new ModelError(`The model request timed out after ${Math.round(wait / 1000)}s`, usage, undefined, true);
  if (error instanceof Anthropic.APIConnectionError)
    return new ModelError(`The model request failed: ${error.message}`, usage, undefined, true);
  if (error instanceof Anthropic.APIError && error.status)
    return new ModelError(`The model returned HTTP ${error.status}: ${error.message.slice(0, 300)}`, usage, error.status);
  return new ModelError(`The model request failed: ${(error as Error).message}`, usage);
}
