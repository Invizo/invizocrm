import { workspaceDb } from "@/lib/db";
import { websitePath } from "@/lib/support/permissions";
import { ensureWidget } from "@/lib/support/widget";
import { tenantWhere, type Tenant } from "@/lib/support/tenant";

export type ChecklistStep = { id: string; label: string; done: boolean; href: string };

/** Setup progress from real state, never from ticks; `canGoLive` mirrors the bot's enable rule. */
export async function setupChecklist(tenant: Tenant): Promise<{ steps: ChecklistStep[]; done: number; canGoLive: boolean }> {
  const db = workspaceDb(tenant.workspaceId);
  const [bot, readySources, widget] = await Promise.all([
    db.supportBot.findUnique({ where: { websiteId: tenant.websiteId }, select: { enabled: true, testPassedAt: true } }),
    db.botSource.count({ where: { ...tenantWhere(tenant), status: "READY", passageCount: { gt: 0 } } }),
    db.supportWidget.findUnique({ where: { websiteId: tenant.websiteId }, select: { allowedDomains: true, loadedAt: true } }),
  ]);
  const steps: ChecklistStep[] = [
    // The chat window works without a chatbot, so its two steps come first.
    {
      id: "widget",
      label: "Allow the domains of the website",
      done: (widget?.allowedDomains.length ?? 0) > 0,
      href: `${websitePath(tenant.websiteId, "widget")}#domains`,
    },
    {
      id: "script",
      label: "Install the script on the website",
      done: Boolean(widget?.loadedAt),
      href: `${websitePath(tenant.websiteId, "widget")}#install`,
    },
    {
      id: "sources",
      label: "Add a source the chatbot can answer from",
      done: readySources > 0,
      href: websitePath(tenant.websiteId, "bot"),
    },
    { id: "profile", label: "Save the chatbot profile", done: Boolean(bot), href: websitePath(tenant.websiteId, "bot") },
    { id: "test", label: "Pass a test question", done: Boolean(bot?.testPassedAt), href: websitePath(tenant.websiteId, "bot") },
    { id: "live", label: "Turn the chatbot on", done: Boolean(bot?.enabled), href: websitePath(tenant.websiteId, "bot") },
  ];
  return { steps, done: steps.filter((s) => s.done).length, canGoLive: readySources > 0 && Boolean(bot?.testPassedAt) };
}

/** Copies preferences, messages, form and domains from another website of the same workspace; the key stays this website's own. */
export async function copyWidgetSettings(tenant: Tenant, fromWebsiteId: number) {
  const db = workspaceDb(tenant.workspaceId);
  const source = await db.supportWidget.findFirst({ where: { websiteId: fromWebsiteId, workspaceId: tenant.workspaceId } });
  if (!source || fromWebsiteId === tenant.websiteId) return false;
  await ensureWidget(tenant);
  await db.supportWidget.update({
    where: { websiteId: tenant.websiteId },
    data: {
      allowedDomains: source.allowedDomains,
      prechatFields: source.prechatFields as object,
      autoMessages: source.autoMessages as object,
      quickReplies: source.quickReplies as object,
      autoCloseDays: source.autoCloseDays,
      botFirst: source.botFirst,
      accentColor: source.accentColor,
      launcher: source.launcher,
      side: source.side,
      languages: source.languages,
      offlineMode: source.offlineMode,
      greetingSeconds: source.greetingSeconds,
      pathRules: source.pathRules,
      headerTitle: source.headerTitle,
      showTeam: source.showTeam,
      headerPattern: source.headerPattern,
    },
  });
  return true;
}
