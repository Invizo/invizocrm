"use client";

import { useNow } from "@/components/crm/use-now";
import { useLocale, useT } from "@/lib/i18n/client";
import { formatWaited } from "@/lib/i18n/format";

/** How urgency is shown: in words, never as a colored dot. */
export function WaitingTime({ since }: { since: string }) {
  const t = useT("common");
  const locale = useLocale();
  const now = useNow();
  const time = formatWaited(locale, since, now);
  return (
    // The server renders a moment before the browser does.
    <time className="waiting" dateTime={since} suppressHydrationWarning>
      {time ? t("waiting", { time }) : t("waitingNew")}
    </time>
  );
}
