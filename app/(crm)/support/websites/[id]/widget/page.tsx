import { WidgetSetup } from "@/components/invizo/support/widget-setup";
import { websiteRules } from "@/lib/support/effective-settings";
import { openSection } from "@/lib/support/manage";
import { withinBusinessHours } from "@/lib/support/presence";
import { getSettings } from "@/lib/support/settings";
import type { DayKey } from "@/lib/support/targets";
import { ensureWidget } from "@/lib/support/widget";
import { setupChecklist } from "@/lib/support/widget-admin";
import { publicTeam } from "@/lib/support/widget-team";
import { getT } from "@/lib/i18n/server";
import { appAddress } from "@/lib/settings/address";

export async function generateMetadata() {
  return { title: (await getT("supportAdmin"))("widgetTitle") };
}

export default async function Page({ params }: { params: Promise<{ id: string }> }) {
  const { context, permissions, website, websites, tenant } = await openSection((await params).id, "widget");
  const t = await getT("supportAdmin");
  const [widget, checklist, bot, settings, rules, team] = await Promise.all([
    ensureWidget(tenant),
    setupChecklist(tenant),
    context.db.supportBot.findUnique({
      where: { websiteId: tenant.websiteId },
      select: { name: true, greeting: true, accentColor: true },
    }),
    getSettings(tenant),
    websiteRules(tenant),
    // With faces, so the preview can show them the moment the box is ticked.
    publicTeam(tenant, true),
  ]);
  const clock = (minute: number) => `${Math.floor(minute / 60)}:${String(minute % 60).padStart(2, "0")}`;
  const days = (
    Object.entries({
      mon: t("widgetDayMon"),
      tue: t("widgetDayTue"),
      wed: t("widgetDayWed"),
      thu: t("widgetDayThu"),
      fri: t("widgetDayFri"),
      sat: t("widgetDaySat"),
      sun: t("widgetDaySun"),
    }) as [DayKey, string][]
  ).flatMap(([key, name]) => {
    const window = settings.businessHours.days[key];
    return window ? [t("widgetHoursDay", { day: name, from: clock(window[0]), to: clock(window[1]) })] : [];
  });
  const hoursSummary = days.length
    ? t("widgetHoursSummary", { days: days.join(", "), timezone: settings.businessHours.timezone })
    : t("widgetHoursNone");
  return (
    <WidgetSetup
      key={website.id}
      websiteId={website.id}
      websiteName={website.name}
      canEdit={permissions.editWidget}
      origin={new URL(appAddress()).origin}
      otherWebsites={websites.filter((a) => !a.archived && a.id !== website.id).map((a) => ({ id: a.id, name: a.name }))}
      widget={{
        key: widget.key,
        allowedDomains: widget.allowedDomains,
        prechatFields: widget.prechatFields as { key: string; label: string; required: boolean }[],
        autoMessages: widget.autoMessages as { greeting?: string; away?: string; handoff?: string },
        quickReplies: widget.quickReplies as { keyword: string; reply: string }[],
        autoCloseDays: widget.autoCloseDays,
        botFirst: widget.botFirst,
        platform: widget.platform,
        loaded: widget.loadedAt && widget.loadedOn ? { at: widget.loadedAt.toISOString(), on: widget.loadedOn } : null,
        refused: widget.refusedAt && widget.refusedOn ? { at: widget.refusedAt.toISOString(), on: widget.refusedOn } : null,
        accentColor: widget.accentColor,
        launcher: widget.launcher,
        side: widget.side,
        languages: widget.languages,
        offlineMode: widget.offlineMode,
        greetingSeconds: widget.greetingSeconds,
        pathRules: widget.pathRules,
        secureMode: widget.secureMode,
        requireIdentity: widget.requireIdentity,
        headerTitle: widget.headerTitle,
        showTeam: widget.showTeam,
        headerPattern: widget.headerPattern,
        askDetails: widget.askDetails,
        privacyText: widget.privacyText,
        privacyUrl: widget.privacyUrl,
        // The secret itself never reaches the page; only whether one exists.
        hasSecret: Boolean(widget.identitySecretEncrypted),
      }}
      preview={{ replyMinutes: rules.targets.NORMAL, team }}
      hours={{ summary: hoursSummary, open: withinBusinessHours(settings.businessHours, new Date()) }}
      look={{
        botName: bot?.name ?? "Assistant",
        botGreeting: bot?.greeting ?? "Hello. Ask about a home, an area or a viewing.",
        accent: bot?.accentColor ?? "#4f46e5",
      }}
      checklist={checklist}
    />
  );
}
