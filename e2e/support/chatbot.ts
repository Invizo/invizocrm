import { createServer, type IncomingMessage } from "node:http";
import type { AddressInfo } from "node:net";
import { addProvider } from "@/lib/ai/providers";
import { createTextSource } from "@/lib/support-bot/sources";
import { markTestPassed, saveProfile, setEnabled } from "@/lib/support-bot/profile";
import { allowAi, said, type Turn } from "@/tests/support/ai";
import type { World } from "./world";

type Sent = { messages: { role: string; content?: string }[]; tools?: { function: { name: string } }[] };

const read = async (request: IncomingMessage) => {
  const parts: Buffer[] = [];
  for await (const part of request) parts.push(part as Buffer);
  return JSON.parse(Buffer.concat(parts).toString("utf8")) as Sent;
};

/** An AI service on this machine that answers as the test says, one turn for each question. The app calls it over HTTP. */
async function modelServer(turns: Turn[]) {
  let turn = 0;
  const seen: Sent[] = [];
  const server = createServer(async (request, response) => {
    const sent = await read(request);
    seen.push(sent);
    const message = (() => {
      // Side jobs such as a summary come without tools and are not what a test counts.
      if (!sent.tools?.length) return { content: "{}" };
      const now = turns[turn];
      if (!now) return null;
      const told = sent.messages.filter(({ role }) => role === "tool").map(({ content }) => content ?? "");
      const next = now.use?.[told.length];
      if (next) {
        const [name, input] = next;
        const given = JSON.stringify(typeof input === "function" ? input(told) : input);
        return {
          content: null,
          tool_calls: [{ id: `call_${told.length}`, type: "function", function: { name, arguments: given } }],
        };
      }
      turn += 1;
      const asked = sent.messages.find(({ role }) => role === "user")?.content ?? "";
      const say = typeof now.say === "function" ? now.say(told, asked) : (now.say ?? "Done.");
      return now.fail ? null : { content: JSON.stringify(said(say)) };
    })();
    response.writeHead(message ? 200 : 500, { "content-type": "application/json" });
    response.end(JSON.stringify({ choices: [{ message }], usage: { prompt_tokens: 1, completion_tokens: 1 } }));
  });
  await new Promise<void>((done) => server.listen(0, "127.0.0.1", done));
  return {
    seen,
    url: `http://127.0.0.1:${(server.address() as AddressInfo).port}/v1`,
    close: () => new Promise<void>((done) => server.close(() => done()).closeAllConnections()),
  };
}

/** Turns the chatbot of a world on, with an AI service that takes these turns. */
export async function chatbotIn(world: World, turns: Turn[], profile: Partial<Parameters<typeof saveProfile>[1]> = {}) {
  const model = await modelServer(turns);
  await createTextSource(world.tenant, {
    title: "Office",
    content: "## Opening times\n\nThe office opens at nine and closes at six.",
  });
  await addProvider(world.workspaceId, {
    kind: "other",
    name: "Test",
    baseUrl: model.url,
    model: "stand-in",
    apiKey: "sk-test-1234567890",
  });
  await allowAi(world.workspaceId, true);
  await saveProfile(world.tenant, {
    ...{ name: "Helper", greeting: "Hello", tone: "friendly", topics: [], sensitiveTopics: [], minConfidence: 0.6 },
    ...{ accentColor: null, answerMode: "ai_first" },
    ...profile,
  });
  await markTestPassed(world.tenant);
  await setEnabled(world.tenant, true);
  return model;
}
