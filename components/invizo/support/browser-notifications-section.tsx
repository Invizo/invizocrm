"use client";

import { useState } from "react";
import { useT } from "@/lib/i18n/client";
import { rich } from "@/lib/i18n/rich";
import { playChime, setSoundEnabled, soundEnabled } from "@/lib/support/chime";
import { useSupportNotifications } from "@/components/invizo/support/notification-provider";
import { C } from "@/lib/invizo/tokens";

/** Settings > Notifications > Preferences: system notifications for support activity, per user. */
export function BrowserNotificationsSection({ embedded = false }: { embedded?: boolean }) {
  const t = useT("support");
  const support = useSupportNotifications();
  const [busy, setBusy] = useState(false);
  const [sound, setSound] = useState(() => (typeof window === "undefined" ? true : soundEnabled()));
  if (!support) return null;
  const { prefs, permission } = support;
  const on = prefs.browserNotifications && permission === "granted";

  const toggle = async (next: boolean) => {
    setBusy(true);
    await (next ? support.enableBrowser() : support.disableBrowser());
    setBusy(false);
  };

  return (
    <section
      aria-labelledby="browser-notifications-title"
      style={{
        display: "grid",
        gap: 10,
        ...(embedded ? null : { border: `1px solid ${C.borderLight}`, borderRadius: 10, padding: 16 }),
      }}
    >
      <div>
        <h3 id="browser-notifications-title" style={{ margin: 0, fontSize: 14, fontWeight: 600, color: C.text }}>
          {t("bnTitle")}
        </h3>
        <p style={{ margin: "4px 0 0", fontSize: 12, color: C.textSub }}>{t("bnIntro")}</p>
      </div>
      {permission === "unsupported" ? (
        <p role="status" style={{ margin: 0, fontSize: 13, color: C.textSub }}>
          {t("bnUnsupported")}
        </p>
      ) : (
        <label className="support-check" style={{ display: "flex", gap: 10, fontSize: 14, color: C.text }}>
          <input
            type="checkbox"
            checked={on}
            disabled={busy || permission === "denied"}
            onChange={(event) => void toggle(event.target.checked)}
          />
          {t("bnToggle")}
        </label>
      )}
      {permission === "denied" ? (
        <p role="status" style={{ margin: 0, fontSize: 13, color: C.textSub }}>
          {t("bnBlocked")}
        </p>
      ) : null}
      {prefs.browserNotifications && permission === "default" ? (
        <p role="status" style={{ margin: 0, fontSize: 13, color: C.textSub }}>
          {rich(t("bnPending"), {
            allow: (words) => (
              <button
                type="button"
                onClick={() => void support.enableBrowser()}
                style={{
                  border: 0,
                  background: "none",
                  padding: 0,
                  color: C.primary,
                  font: "inherit",
                  fontWeight: 600,
                  cursor: "pointer",
                  textDecoration: "underline",
                }}
              >
                {words}
              </button>
            ),
          })}
        </p>
      ) : null}
      <label className="support-check" style={{ display: "flex", gap: 10, fontSize: 14, color: C.text }}>
        <input
          type="checkbox"
          checked={sound}
          onChange={(event) => {
            setSound(event.target.checked);
            setSoundEnabled(event.target.checked);
            if (event.target.checked) playChime();
          }}
        />
        {t("bnSound")}
      </label>
      <label className="support-check" style={{ display: "flex", gap: 10, fontSize: 14, color: C.text }}>
        <input type="checkbox" checked={prefs.previews} onChange={(event) => void support.setPreviews(event.target.checked)} />
        {t("bnPreviews")}
      </label>
      <p style={{ margin: 0, fontSize: 12, color: C.textSub }}>{t("bnPreviewsNote")}</p>
    </section>
  );
}
