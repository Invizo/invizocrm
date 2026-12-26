import { NoAccess } from "@/components/crm/page-state";
import { SettingsRail } from "@/components/invizo/layout/settings-rail";
import { getCrmContext } from "@/lib/access/context";
import { maySettings, SETTINGS_AREAS } from "@/lib/access/permissions";
import { visibleSettings } from "@/lib/nav/pages";
import { supportPagesFor } from "@/lib/support/access";

export default async function SettingsLayout({ children }: { children: React.ReactNode }) {
  const context = await getCrmContext();
  const { access, acting } = context;
  // The other person's account is theirs, also while an admin is logged in as them.
  if (acting) return <NoAccess />;
  return (
    <div className="settings-layout">
      <SettingsRail
        pages={visibleSettings({
          settings: SETTINGS_AREAS.filter((area) => maySettings(access, area)),
          supportPages: await supportPagesFor(context),
        })}
      />
      <div className="settings-content">{children}</div>
    </div>
  );
}
