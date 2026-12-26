import assert from "node:assert/strict";
import http from "node:http";
import https from "node:https";
import { syncBuiltinESMExports } from "node:module";
import { after, test } from "node:test";
import { addProvider } from "@/lib/ai/providers";
import { closeDb, workspaceDb } from "@/lib/db";
import { closeQueue } from "@/lib/queue/jobs";
import { closeRateLimit } from "@/lib/security/rate-limit";
import { summarizeAtHandoff } from "@/lib/support-bot/assist";
import { supportBotModelCall } from "@/lib/support-bot/model-chain";
import * as profile from "@/lib/support-bot/profile";
import { createTextSource } from "@/lib/support-bot/sources";
import { sendChatMessage } from "@/lib/support/chat";
import { runPendingTranslations } from "@/lib/support/ticket-translation";
import { appendMessage } from "@/lib/support/tickets";
import { translate, TranslateError } from "@/lib/support/translate";
import { allowAi } from "@/tests/support/ai";
import { supportWorld } from "@/tests/support/support";

/** Every request that leaves for the AI service of the test is written down here and refused. */
const SERVICE = "ai-service.example.com";
const asked: string[] = [];
const real = { http: http.request, https: https.request };
const watch = (request: typeof https.request) =>
  function (this: unknown, ...input: unknown[]) {
    const target = input[0] as URL | string | { hostname?: string; host?: string };
    const host =
      target instanceof URL
        ? target.hostname
        : typeof target === "string"
          ? new URL(target).hostname
          : (target.hostname ?? target.host);
    if (host !== SERVICE) return Reflect.apply(request, this, input);
    asked.push(host);
    throw new Error("refused by the test");
  } as typeof https.request;
http.request = watch(http.request);
https.request = watch(https.request);
syncBuiltinESMExports();
after(async () => {
  Object.assign(http, { request: real.http });
  Object.assign(https, { request: real.https });
  syncBuiltinESMExports();
  await closeQueue();
  await closeRateLimit();
  await closeDb();
});

test("without the workspace's agreement no text leaves for an AI service, whatever is asked", async () => {
  const world = await supportWorld("Nothing sent");
  try {
    const { tenant, workspaceId } = world;
    await addProvider(workspaceId, {
      kind: "other",
      name: "Test service",
      baseUrl: `https://${SERVICE}/v1`,
      model: "stand-in",
      apiKey: "sk-test-1234567890",
    });
    await profile.saveProfile(tenant, {
      name: "Helper",
      greeting: "Hello",
      tone: "friendly",
      topics: [],
      sensitiveTopics: [],
      minConfidence: 0.6,
      accentColor: null,
    });
    await createTextSource(tenant, {
      title: "Viewings",
      content: "## Viewings\n\nHomes at the harbour can be seen on Friday and Saturday.",
    });
    // Agreed once, set everything up, then withdrawn: the settings stay, the agreement does not.
    await allowAi(workspaceId, true);
    await profile.markTestPassed(tenant);
    await profile.setEnabled(tenant, true);
    const translating = { translateEnabled: true, translateReview: true, translateMark: true };
    await workspaceDb(workspaceId).supportWorkspaceSettings.upsert({
      where: { workspaceId },
      create: { workspaceId, ...translating },
      update: translating,
    });
    await allowAi(workspaceId, false);

    const everything = async (visitor: string) => {
      const { ticketId } = await sendChatMessage(tenant, visitor, { message: "Hallo, ist die Wohnung am Hafen noch frei?" });
      await appendMessage(tenant, ticketId, { authorType: "AGENT", body: "Yes, it is still available." });
      await sendChatMessage(tenant, visitor, { ticketId, message: "Kann ich sie am Freitag sehen?" });
      await runPendingTranslations(tenant, ticketId);
      await summarizeAtHandoff(tenant, ticketId);
      return ticketId;
    };
    const ticketId = await everything("visitor-one");
    await assert.rejects(
      translate(workspaceId, { text: "Guten Tag", to: "en" }),
      (error: TranslateError) => error.code === "consent",
    );
    assert.equal(await supportBotModelCall(workspaceId), null, "drafts and summaries asked for in the inbox have nobody to ask");
    assert.deepEqual(asked, []);
    const said = await workspaceDb(workspaceId).supportMessage.findMany({
      where: { ticketId, authorType: "VISITOR" },
      select: { translation: true },
    });
    assert.ok(
      said.every((message) => message.translation === null),
      "nothing waits to be translated later either",
    );

    // The same steps after the agreement do ask the service, so the silence above is not an accident.
    await allowAi(workspaceId, true);
    await everything("visitor-two");
    assert.ok(asked.length > 0);
  } finally {
    await world.cleanup();
  }
});
