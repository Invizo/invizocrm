"use client";

import Link from "next/link";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useCallback, useRef, useState } from "react";
import { Bell } from "lucide-react";
import { useDismiss } from "@/components/invizo/layout/use-dismiss";
import { useFormat } from "@/components/invizo/layout/workspace-context";
import { request } from "@/lib/http/client";
import { useT } from "@/lib/i18n/client";
import { KIND_KEY, useSupportNotifications } from "@/components/invizo/support/notification-provider";
import type { NotificationRow } from "@/lib/records/notifications";

const KEY = ["notifications"];

/** What was assigned to the person or mentions them. Opening the list marks it as read. */
export function Notifications() {
  const t = useT("records");
  const c = useT("common");
  const shell = useT("shell");
  const support = useSupportNotifications();
  const format = useFormat();
  const client = useQueryClient();
  const [open, setOpen] = useState(false);
  const root = useRef<HTMLDivElement>(null);
  const button = useRef<HTMLButtonElement>(null);
  const close = useCallback(() => setOpen(false), []);
  useDismiss(open, close, root, button);
  const list = useQuery({
    queryKey: KEY,
    queryFn: () => request<{ unread: number; items: NotificationRow[] }>("/api/notifications"),
    refetchInterval: 60_000,
  });
  const unread = list.data?.unread ?? 0;
  const waiting = support?.unread ?? 0;
  const total = unread + waiting;
  const conversations = support?.entries.slice(0, 8) ?? [];
  const toggle = () => {
    setOpen(!open);
    // The list keeps showing what was new until it is opened again.
    if (!open && unread)
      void request("/api/notifications", { method: "POST" }).then(() =>
        client.setQueryData(KEY, (now: typeof list.data) => now && { ...now, unread: 0 }),
      );
  };
  return (
    <div ref={root} style={{ position: "relative" }}>
      <button
        ref={button}
        type="button"
        className="shell-icon-btn"
        data-variant="ghost"
        aria-expanded={open}
        aria-label={total ? t("notificationsUnread", { count: total }) : t("notifications")}
        onClick={toggle}
      >
        <Bell size={20} strokeWidth={1.75} aria-hidden />
        {total ? (
          <span className="crm-count num" aria-hidden>
            {total > 99 ? "99+" : total}
          </span>
        ) : null}
      </button>
      {open ? (
        <div className="shell-menu crm-notifications" role="region" aria-label={t("notifications")}>
          {conversations.length ? (
            <ul className="ui-rows">
              {conversations.map((entry) => (
                <li key={entry.id} style={{ display: "block" }}>
                  <Link
                    href={`/support/inbox?ticket=${entry.ticketId}`}
                    className="link"
                    onClick={close}
                    style={{ fontWeight: 600 }}
                  >
                    {shell(KIND_KEY[entry.kind])}: {entry.sender}
                  </Link>
                  <div className="muted">
                    {entry.subject}, {format.ago(entry.at)}
                  </div>
                </li>
              ))}
            </ul>
          ) : null}
          {!list.data ? (
            <p className="crm-pad" role="status">
              {list.isError ? c("loadFailed", { what: t("notifications") }) : c("loading")}
            </p>
          ) : list.data.items.length === 0 ? (
            conversations.length ? null : (
              <p className="crm-pad muted">{t("notificationsEmpty")}</p>
            )
          ) : (
            <ul className="ui-rows">
              {list.data.items.map((item) => {
                const words = t(`notified_${item.kind}`, { by: item.by, name: item.recordLabel });
                return (
                  <li key={item.id} style={{ display: "block" }}>
                    {item.href ? (
                      <Link href={item.href} className="link" onClick={close} style={{ fontWeight: item.read ? 400 : 600 }}>
                        {words}
                      </Link>
                    ) : (
                      words
                    )}
                    <div className="muted">{format.ago(item.at)}</div>
                  </li>
                );
              })}
            </ul>
          )}
        </div>
      ) : null}
    </div>
  );
}
