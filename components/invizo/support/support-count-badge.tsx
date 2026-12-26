"use client";

import { useT } from "@/lib/i18n/client";
import { useSupportNotifications } from "@/components/invizo/support/notification-provider";

export const INBOX_HREF = "/support/inbox";

export function formatCount(count: number) {
  return count > 99 ? "99+" : String(count);
}

export function useInboxUnread() {
  return useSupportNotifications()?.unread ?? 0;
}

/** Unread support count for the sidebar; renders nothing at zero. The text is read as part of the link name. */
export function SupportCountBadge() {
  const t = useT("shell");
  const unread = useInboxUnread();
  if (unread <= 0) return null;
  return (
    <span
      className="shell-count-badge"
      role="status"
      aria-label={unread > 99 ? t("navUnreadMany") : t("navUnread", { count: unread })}
    >
      {formatCount(unread)}
    </span>
  );
}
