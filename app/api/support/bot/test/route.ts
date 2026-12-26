import { NextResponse, type NextRequest } from "next/server";
import { z } from "zod";
import type { ModelCall } from "@/lib/ai/model";
import { openSkills } from "@/lib/assistant/tools";
import { requireSupportAccess } from "@/lib/support/access";
import { activeTranslation } from "@/lib/support/ticket-translation";
import { translate, TranslateError } from "@/lib/support/translate";
import { translateStatus } from "@/lib/support/translate-status";
import { answerQuestion } from "@/lib/support-bot/answer";
import { supportBotModelCall } from "@/lib/support-bot/model-chain";
import { markTestPassed, toProfile } from "@/lib/support-bot/profile";
import { getT } from "@/lib/i18n/server";

export async function POST(req: NextRequest) {
  const body = z
    .object({ websiteId: z.number().int().positive(), question: z.string().trim().min(1).max(1000) })
    .safeParse(await req.json().catch(() => null));
  if (!body.success) return NextResponse.json({ error: (await getT("supportAdmin"))("botApiAskFirst") }, { status: 400 });
  const access = await requireSupportAccess(body.data.websiteId, "editBotSources");
  if (access.error) return access.error;
  const model = await supportBotModelCall(access.tenant.workspaceId);
  // Questions with no matching passage never reach the model, so a missing provider only matters once one is needed.
  const call: ModelCall =
    model ??
    (() => {
      throw new Error("no provider");
    });
  // A website that translates asks the bot the same way the chat window would: in English, answered in the question's language.
  let english: string | null = null;
  if (await activeTranslation(access.tenant)) {
    try {
      english = (await translate(access.tenant.workspaceId, { text: body.data.question, to: "en" })).text;
    } catch (error) {
      if (!(error instanceof TranslateError)) throw error;
      return NextResponse.json(
        { error: `${error.message} In a chat the visitor would be offered a person.` },
        { status: translateStatus(error.code) },
      );
    }
  }
  const result = await answerQuestion(
    access.tenant,
    {
      question: english ?? body.data.question,
      original: body.data.question,
      profile: await toProfile(access.tenant),
      test: true,
      skills: (sources) => openSkills(access.tenant, sources, { talk: null }),
    },
    { call },
  );
  if (!model && result.reason === "model_error")
    return NextResponse.json({ error: (await getT("supportAdmin"))("botApiNoProvider") }, { status: 503 });
  if (result.outcome === "ANSWERED") await markTestPassed(access.tenant);
  return NextResponse.json(result);
}
