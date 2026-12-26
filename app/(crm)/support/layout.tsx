import { I18nProvider } from "@/lib/i18n/client";
import { getMessages } from "@/lib/i18n/server";

/**
 * Gives every Support page its texts: `support` (inbox, shared layout) and `supportAdmin` (the other Support pages).
 * The inbox also opens the CRM forms for leads, viewings and tasks.
 */
export default async function SupportLayout({ children }: { children: React.ReactNode }) {
  return (
    <I18nProvider messages={await getMessages(["support", "supportAdmin", "settings", "records", "calendar"])}>
      {children}
    </I18nProvider>
  );
}
