import { Providers } from "@/components/invizo/layout/providers";
import { DemoBar } from "@/components/demo/demo-bar";
import { isDemo } from "@/lib/demo/page";
import { I18nProvider } from "@/lib/i18n/client";
import { getLocale, getMessages } from "@/lib/i18n/server";

export default async function EntryLayout({ children }: { children: React.ReactNode }) {
  return (
    <I18nProvider locale={await getLocale()} messages={await getMessages(["common", "auth", "calendar", "intake"])}>
      <Providers>
        {(await isDemo()) ? <DemoBar /> : null}
        {children}
      </Providers>
    </I18nProvider>
  );
}
