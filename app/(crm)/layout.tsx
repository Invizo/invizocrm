import { CrmShell } from "@/components/invizo/layout/crm-shell";
import { Notifications } from "@/components/crm/notifications";
import { Providers } from "@/components/invizo/layout/providers";
import { SupportNotificationProvider } from "@/components/invizo/support/notification-provider";
import { PresenceProvider } from "@/components/invizo/support/presence-beat";
import { SupportCountBadge } from "@/components/invizo/support/support-count-badge";
import { WorkspaceProvider } from "@/components/invizo/layout/workspace-context";
import { getCrmContext } from "@/lib/access/context";
import { levelOf, maySettings, offers, RECORD_TYPES, SETTINGS_AREAS } from "@/lib/access/permissions";
import { systemDb } from "@/lib/db";
import { developerPages } from "@/lib/developers/pages";
import { I18nProvider } from "@/lib/i18n/client";
import { getLocale, getMessages } from "@/lib/i18n/server";
import { settings as appSettings } from "@/lib/settings/env";
import { visibleSections, visibleSettings } from "@/lib/nav/pages";
import { supportPagesFor } from "@/lib/support/access";
import { storedStatus } from "@/lib/support/presence";
import { weekStartOf } from "@/lib/regions";
import { branchChoices } from "@/lib/workspace/branches";

export default async function CrmLayout({ children }: { children: React.ReactNode }) {
  const context = await getCrmContext();
  const { user, workspace, access, acting, accountLocked, onlyThisWorkspace } = context;
  const supportPages = await supportPagesFor(context);
  const viewer = {
    settings: SETTINGS_AREAS.filter((area) => maySettings(access, area)),
    supportPages,
    records: RECORD_TYPES.filter((type) => levelOf(access, type, "read") !== "no"),
    developers: await developerPages(context),
  };
  const [locale, messages, memberships, status, branches] = await Promise.all([
    getLocale(),
    getMessages([
      "common",
      "shell",
      "auth",
      "settings",
      "records",
      "calendar",
      "calendars",
      "moves",
      "properties",
      "deals",
      "today",
      "sending",
      "channels",
      "automation",
      "intake",
      "mail",
      "listings",
      "outgoing",
      "portals",
      "templates",
      "operations",
      "results",
      "developers",
    ]),
    systemDb().membership.findMany({
      where: { userId: user.id, deactivatedAt: null },
      select: { workspace: { select: { id: true, name: true } } },
      orderBy: { createdAt: "asc" },
    }),
    // An admin who is logged in as someone does not make that person available for chats.
    supportPages.length && !acting ? storedStatus(workspace.id, user.id) : null,
    branchChoices(context.db, access),
  ]);
  const { MAP_STYLE_URL, GEOCODER_URL } = appSettings();
  const { id, name, timeZone, country, currency, areaUnit } = workspace;
  const shell = (
    <CrmShell
      sections={visibleSections(viewer)}
      badges={{ "/support/inbox": <SupportCountBadge /> }}
      topBar={<Notifications />}
      settings={acting ? [] : visibleSettings(viewer)}
      workspaces={onlyThisWorkspace ? [] : memberships.map((entry) => entry.workspace)}
    >
      {children}
    </CrmShell>
  );
  return (
    <I18nProvider locale={locale} messages={messages}>
      <WorkspaceProvider
        value={{
          id,
          name,
          timeZone,
          country,
          currency,
          areaUnit,
          weekStart: weekStartOf(workspace),
          userId: user.id,
          userName: user.name,
          admin: access.admin,
          branches,
          offers: offers(access),
          accountLocked,
          acting: acting !== null,
          demo: appSettings().DEMO_MODE,
          mapStyle: MAP_STYLE_URL ?? null,
          addressLookup: Boolean(GEOCODER_URL),
        }}
      >
        <Providers>
          {supportPages.length ? (
            <SupportNotificationProvider>
              {acting ? shell : <PresenceProvider initial={status}>{shell}</PresenceProvider>}
            </SupportNotificationProvider>
          ) : (
            shell
          )}
        </Providers>
      </WorkspaceProvider>
    </I18nProvider>
  );
}
