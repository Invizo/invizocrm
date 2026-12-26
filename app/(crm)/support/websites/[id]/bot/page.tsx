import { BotView } from "@/components/invizo/support/bot-view";
import { aiConsent } from "@/lib/ai/providers";
import { getT } from "@/lib/i18n/server";
import { getInsights } from "@/lib/support-bot/insights";
import { getBot } from "@/lib/support-bot/profile";
import { listSources } from "@/lib/support-bot/sources";
import { flowCounts } from "@/lib/support-flows/counts";
import { listFlows, publishedArticles } from "@/lib/support-flows/store";
import { openSection } from "@/lib/support/manage";

export async function generateMetadata() {
  return { title: (await getT("shell"))("navChatbot") };
}

export default async function Page({ params }: { params: Promise<{ id: string }> }) {
  const { workspaceId, permissions, website, tenant } = await openSection((await params).id, "bot");
  const [{ bot, readySources, canEnable }, sources, insights, modelConsent] = await Promise.all([
    getBot(tenant),
    listSources(tenant),
    getInsights(tenant, 30),
    aiConsent(workspaceId),
  ]);
  const [flows, articles, week, month, quarter] = await Promise.all([
    listFlows(tenant),
    publishedArticles(tenant),
    flowCounts(tenant, 7),
    flowCounts(tenant, 30),
    flowCounts(tenant, 90),
  ]);
  return (
    <BotView
      key={website.id}
      websiteId={website.id}
      websiteName={website.name}
      flows={{ flows, articles: articles.map(({ id, title }) => ({ id, title })), counts: { 7: week, 30: month, 90: quarter } }}
      canEditBot={permissions.editBot}
      canEditSources={permissions.editBotSources}
      readySources={readySources}
      canEnable={canEnable}
      bot={{
        enabled: bot.enabled,
        name: bot.name,
        greeting: bot.greeting,
        tone: bot.tone,
        topics: bot.topics,
        sensitiveTopics: bot.sensitiveTopics,
        answerMode: bot.answerMode === "ai_first" ? "ai_first" : "assist",
        minConfidence: bot.minConfidence,
        accentColor: bot.accentColor,
        modelConsent,
        testPassed: Boolean(bot.testPassedAt),
      }}
      insights={{ ...insights, unanswered: insights.unanswered.map((u) => ({ ...u, lastAt: u.lastAt.toISOString() })) }}
      sources={sources.map((s) => ({ ...s, lastReadAt: s.lastReadAt?.toISOString() ?? null }))}
    />
  );
}
