import { workspaceDb } from "@/lib/db";
import { websiteRules } from "@/lib/support/effective-settings";
import { withinBusinessHours } from "@/lib/support/presence";
import { nextOpening } from "@/lib/support/targets";
import { privacyWording } from "@/lib/support/privacy-wording";
import { requireTenant } from "@/lib/support/tenant";
import type { getWidgetByKey } from "@/lib/support/widget";
import { publicTeam } from "@/lib/support/widget-team";
import { replyHintFor, WIDGET_STRINGS, widgetLanguage } from "@/lib/support/widget-strings";

/** What the public chat window needs to draw itself, for the embed and for an emailed link. Null when the website is gone. */
export async function publicChatProps(
  widget: NonNullable<Awaited<ReturnType<typeof getWidgetByKey>>>,
  asked?: string | string[],
) {
  const db = workspaceDb(widget.workspaceId);
  const [website, settings, bot] = await Promise.all([
    db.website.findUnique({ where: { id: widget.websiteId }, select: { slug: true, workspace: { select: { slug: true } } } }),
    websiteRules({ workspaceId: widget.workspaceId, websiteId: widget.websiteId }),
    db.supportBot.findUnique({
      where: { websiteId: widget.websiteId },
      select: { enabled: true, name: true, greeting: true, accentColor: true, answerMode: true },
    }),
  ]);
  if (!website) return null;
  const live = bot?.enabled ? bot : null;
  const { targets, hours } = settings;
  const messages = widget.autoMessages as { greeting?: string };
  const lang = widgetLanguage(Array.isArray(asked) ? asked[0] : asked, widget.languages);
  const now = new Date();
  const away = !withinBusinessHours(hours, now);
  return {
    widgetKey: widget.key,
    prechatFields: widget.prechatFields as { key: string; label: string; required: boolean }[],
    askDetails: widget.askDetails,
    privacy: privacyWording(widget, lang),
    greeting: messages.greeting || (live ? live.greeting : null),
    botName: live ? live.name : null,
    accent: widget.accentColor ?? bot?.accentColor ?? null,
    lang,
    strings: WIDGET_STRINGS[lang],
    // A bot that answers first keeps the chat open when the team is away.
    offline: {
      mode: live?.answerMode === "ai_first" && widget.offlineMode === "form" ? "bot" : widget.offlineMode,
      away,
      backAt: away ? (nextOpening(hours, now)?.toISOString() ?? null) : null,
    },
    headerTitle: widget.headerTitle,
    headerPattern: widget.headerPattern,
    team: await publicTeam(requireTenant({ workspaceId: widget.workspaceId, websiteId: widget.websiteId }), widget.showTeam),
    replyHint: replyHintFor(lang, targets.NORMAL),
    helpBase: `/help/${encodeURIComponent(website.workspace.slug)}/${encodeURIComponent(website.slug)}`,
  };
}
