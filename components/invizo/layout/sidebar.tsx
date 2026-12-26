"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";
import { useEffect, useRef, useState, type ReactNode } from "react";
import { createPortal } from "react-dom";
import { PanelLeftClose, PanelLeftOpen, Search, X } from "lucide-react";
import { AccountMenu } from "@/components/invizo/layout/account-menu";
import { NAV_ICONS } from "@/components/invizo/layout/nav-icons";
import { useT } from "@/lib/i18n/client";
import { currentPage, type NavPage, type NavSection } from "@/lib/nav/pages";

export const SETTINGS_ENTRY: NavPage = { href: "/settings", label: "navSettings", icon: "settings" };

export function Sidebar({
  sections,
  workspaces,
  collapsed,
  open,
  shortcut,
  badges,
  onToggleCollapsed,
  onOpenSearch,
  onClose,
}: {
  sections: NavSection[];
  workspaces: { id: string; name: string }[];
  /** Icon rail, from 1024px only. */
  collapsed: boolean;
  /** Panel over the page, below 1024px. */
  open: boolean;
  shortcut: string;
  badges?: Record<string, ReactNode>;
  onToggleCollapsed: () => void;
  onOpenSearch: () => void;
  onClose: () => void;
}) {
  const t = useT("shell");
  const pathname = usePathname();
  const current = currentPage(pathname, [...sections.flatMap((section) => section.pages), SETTINGS_ENTRY]);
  // The list scrolls on a low screen. The page people are on must not hide below its edge.
  const list = useRef<HTMLElement>(null);
  useEffect(() => {
    const link = list.current?.querySelector('[aria-current="page"]');
    if (!list.current || !link) return;
    const box = list.current.getBoundingClientRect();
    const at = link.getBoundingClientRect();
    if (at.bottom > box.bottom) list.current.scrollTop += at.bottom - box.bottom + 8;
    else if (at.top < box.top) list.current.scrollTop -= box.top - at.top + 8;
  }, [current, open]);
  // Names of the rail's icons, drawn outside the scrolling list so it cannot cut them off.
  const [tip, setTip] = useState<{ label: string; top: number; left: number } | null>(null);
  const showTip = (event: React.SyntheticEvent) => {
    const target = collapsed ? (event.target as HTMLElement).closest<HTMLElement>("[data-tooltip]") : null;
    if (!target) return setTip(null);
    const box = target.getBoundingClientRect();
    setTip({ label: target.dataset.tooltip ?? "", top: box.top + box.height / 2, left: box.right + 8 });
  };

  const entry = (page: NavPage) => {
    const Icon = NAV_ICONS[page.icon];
    const label = t(page.label);
    return (
      <li key={page.href}>
        <Link
          href={page.href}
          className="shell-nav-link"
          aria-current={page === current ? "page" : undefined}
          data-tooltip={label}
          onClick={onClose}
        >
          <Icon size={18} strokeWidth={1.7} aria-hidden />
          <span className="shell-nav-label">{label}</span>
          {badges?.[page.href]}
        </Link>
      </li>
    );
  };

  return (
    <aside
      id="main-menu"
      className="shell-sidebar"
      data-open={open ? "true" : undefined}
      aria-label={t("sidebarLabel")}
      onMouseOver={showTip}
      onMouseLeave={() => setTip(null)}
      onFocus={showTip}
      onBlur={() => setTip(null)}
    >
      <div className="shell-sidebar-head">
        <Link href="/today" className="shell-brand" onClick={onClose}>
          InvizoCRM
        </Link>
        <button
          type="button"
          className="shell-icon-btn shell-collapse-btn"
          data-variant="ghost"
          aria-expanded={!collapsed}
          aria-controls="main-menu"
          aria-label={t(collapsed ? "expandSidebar" : "collapseSidebar")}
          data-tooltip={collapsed ? t("expandSidebar") : undefined}
          onClick={onToggleCollapsed}
        >
          {collapsed ? (
            <PanelLeftOpen size={18} strokeWidth={1.7} aria-hidden />
          ) : (
            <PanelLeftClose size={18} strokeWidth={1.7} aria-hidden />
          )}
        </button>
        <button
          type="button"
          className="shell-icon-btn shell-drawer-close"
          data-variant="ghost"
          aria-label={t("closeNavigation")}
          onClick={onClose}
        >
          <X size={20} strokeWidth={1.75} aria-hidden />
        </button>
      </div>
      <button
        type="button"
        className="shell-search-trigger"
        aria-label={t("searchLabel")}
        aria-keyshortcuts="Meta+K Control+K"
        data-tooltip={collapsed ? t("searchWord") : undefined}
        onClick={onOpenSearch}
      >
        <Search size={16} strokeWidth={1.75} aria-hidden />
        <span className="shell-nav-label" style={{ flex: 1 }}>
          {t("searchWord")}
        </span>
        <kbd className="shell-kbd shell-keys" data-keys={shortcut} aria-hidden />
      </button>
      <nav ref={list} className="shell-sidebar-nav" aria-label={t("sidebarLabel")} onScroll={() => setTip(null)}>
        {sections.map((section) => (
          <div key={section.id}>
            {section.label ? (
              <h2 id={`nav-${section.id}`} className="shell-nav-section-label">
                {t(section.label)}
              </h2>
            ) : null}
            <ul aria-labelledby={section.label ? `nav-${section.id}` : undefined}>{section.pages.map(entry)}</ul>
          </div>
        ))}
        <div style={{ paddingTop: 14 }}>
          <ul>{entry(SETTINGS_ENTRY)}</ul>
        </div>
      </nav>
      <AccountMenu workspaces={workspaces} onNavigate={onClose} />
      {collapsed && tip
        ? createPortal(
            <div className="shell-rail-tip" aria-hidden style={{ top: tip.top, left: tip.left }}>
              {tip.label}
            </div>,
            document.body,
          )
        : null}
    </aside>
  );
}
