import { I18nProvider } from "@/lib/i18n/client";
import { getMessages } from "@/lib/i18n/server";

export default async function DevelopersLayout({ children }: { children: React.ReactNode }) {
  return (
    <I18nProvider messages={await getMessages(["apps", "developers"])}>
      <div className="crm-page dev-page">{children}</div>
    </I18nProvider>
  );
}
