"use client";

import { usePathname } from "next/navigation";
import { useCallback, useEffect, useMemo, useRef, useState, useSyncExternalStore, type ReactNode } from "react";
import { DemoBar } from "@/components/demo/demo-bar";
import { ActingBar } from "@/components/invizo/layout/acting-bar";
import { useWorkspace } from "@/components/invizo/layout/workspace-context";
import { QuickSearch } from "@/components/invizo/layout/quick-search";
import { useShellFocus } from "@/components/invizo/layout/shell-focus";
import { SETTINGS_ENTRY, Sidebar } from "@/components/invizo/layout/sidebar";
import { TopBar } from "@/components/invizo/layout/top-bar";
import { useT } from "@/lib/i18n/client";
import type { FoundPage, NavPage, NavSection } from "@/lib/nav/pages";

const COLLAPSED_KEY = "invizo.menu.collapsed";
const WIDE = "(min-width: 1024px)";

const onWidth = (notify: () => void) => {
  const query = window.matchMedia(WIDE);
  query.addEventListener("change", notify);
  return () => query.removeEventListener("change", notify);
};
const listeners = new Set<() => void>();
const onChoice = (notify: () => void) => {
  listeners.add(notify);
  return () => void listeners.delete(notify);
};
const readChoice = () => {
  try {
    return window.localStorage.getItem(COLLAPSED_KEY) === "1";
  } catch {
    return false;
  }
};
const isMac = () => /Mac|iPhone|iPad/.test(navigator.platform || navigator.userAgent);

export function CrmShell({
  sections,
  settings,
  workspaces,
  badges,
  topBar,
  children,
}: {
  sections: NavSection[];
  settings: NavPage[];
  workspaces: { id: string; name: string }[];
  badges?: Record<string, ReactNode>;
  topBar?: ReactNode;
  children: ReactNode;
}) {
  const t = useT("shell");
  const { demo } = useWorkspace();
  const pathname = usePathname();
  const wide = useSyncExternalStore(
    onWidth,
    () => window.matchMedia(WIDE).matches,
    () => true,
  );
  const chosen = useSyncExternalStore(onChoice, readChoice, () => false);
  const shortcut = useSyncExternalStore(
    onChoice,
    () => (isMac() ? "⌘K" : "Ctrl K"),
    () => "Ctrl K",
  );
  const [menuOpen, setMenuOpen] = useState(false);
  const [searchOpen, setSearchOpen] = useState(false);
  const menuButton = useRef<HTMLButtonElement>(null);
  // An open conversation asks for the width; the saved choice stays as it was.
  const focused = useShellFocus();
  const [expandedOn, setExpandedOn] = useState<string | null>(null);
  const collapsed = wide && (focused ? expandedOn !== pathname : chosen);

  const toggleCollapsed = () => {
    if (focused) return setExpandedOn((current) => (current === pathname ? null : pathname));
    try {
      window.localStorage.setItem(COLLAPSED_KEY, chosen ? "0" : "1");
    } catch {
      // Storage is blocked in this browser, so the menu keeps its size.
    }
    listeners.forEach((notify) => notify());
  };
  const closeMenu = useCallback(() => setMenuOpen(false), []);

  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if ((event.metaKey || event.ctrlKey) && !event.altKey && !event.shiftKey && event.key.toLowerCase() === "k") {
        event.preventDefault();
        setMenuOpen(false);
        setSearchOpen(true);
      }
    };
    document.addEventListener("keydown", onKey);
    return () => document.removeEventListener("keydown", onKey);
  }, []);

  const panel = menuOpen && !wide;
  useEffect(() => {
    if (!panel) return;
    const button = menuButton.current;
    document.querySelector<HTMLElement>("#main-menu .shell-drawer-close")?.focus();
    const onKey = (event: KeyboardEvent) => event.key === "Escape" && setMenuOpen(false);
    document.addEventListener("keydown", onKey);
    return () => {
      document.removeEventListener("keydown", onKey);
      button?.focus();
    };
  }, [panel]);

  const pages = useMemo<FoundPage[]>(() => {
    const found = (page: NavPage, section: string) => ({
      href: page.href,
      label: t(page.label),
      section,
      keywords: page.keywords ?? "",
    });
    return [
      ...sections.flatMap((section) => section.pages.map((page) => found(page, section.label ? t(section.label) : ""))),
      ...settings.map((page) => found(page, t(SETTINGS_ENTRY.label))),
    ];
  }, [sections, settings, t]);

  return (
    <div className="crm-shell" data-collapsed={collapsed ? "true" : undefined}>
      <a href="#main-content" className="shell-skip-link" inert={panel}>
        {t("skipToContent")}
      </a>
      <Sidebar
        sections={sections}
        workspaces={workspaces}
        collapsed={collapsed}
        open={panel}
        shortcut={shortcut}
        badges={badges}
        onToggleCollapsed={toggleCollapsed}
        onOpenSearch={() => {
          setMenuOpen(false);
          setSearchOpen(true);
        }}
        onClose={closeMenu}
      />
      {panel ? (
        <button type="button" className="shell-backdrop" aria-label={t("closeNavigation")} tabIndex={-1} onClick={closeMenu} />
      ) : null}
      <div className="shell-main" inert={panel}>
        <TopBar menuButton={menuButton} menuOpen={panel} onToggleMenu={() => setMenuOpen((value) => !value)}>
          {topBar}
        </TopBar>
        {demo ? <DemoBar /> : null}
        <ActingBar />
        <main
          id="main-content"
          tabIndex={-1}
          className="crm-shell-content"
          data-full={pathname.startsWith("/support/inbox") ? "true" : undefined}
        >
          {children}
        </main>
      </div>
      <QuickSearch open={searchOpen} onClose={() => setSearchOpen(false)} pages={pages} />
    </div>
  );
}
