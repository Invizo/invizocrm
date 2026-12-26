"use client";

import { useSyncExternalStore } from "react";
import { useT } from "@/lib/i18n/client";
import { THEME_COOKIE, THEMES, type ThemeChoice } from "@/lib/theme";

const LABELS = { light: "themeLight", dark: "themeDark", device: "themeDevice" } as const;

const listeners = new Set<() => void>();
const subscribe = (notify: () => void) => {
  listeners.add(notify);
  return () => void listeners.delete(notify);
};
const readTheme = () => (document.documentElement.dataset.theme as ThemeChoice | undefined) ?? "device";

/** Applies the choice to the page and keeps it for the next visit. */
function applyTheme(next: ThemeChoice) {
  if (next === "device") delete document.documentElement.dataset.theme;
  else document.documentElement.dataset.theme = next;
  document.cookie = `${THEME_COOKIE}=${next}; path=/; max-age=31536000; samesite=lax`;
  listeners.forEach((notify) => notify());
}

/** Light, dark or whatever the device uses. Saved in this browser. */
export function ThemeChoiceButtons() {
  const t = useT("shell");
  // The server cannot see the page's theme, so the first paint matches its "device" and then follows the page.
  const choice = useSyncExternalStore(subscribe, readTheme, () => "device" as const);
  return (
    <div className="shell-segment shell-theme" role="group" aria-label={t("theme")}>
      {THEMES.map((theme) => (
        <button key={theme} type="button" aria-pressed={choice === theme} onClick={() => applyTheme(theme)}>
          {t(LABELS[theme])}
        </button>
      ))}
    </div>
  );
}
