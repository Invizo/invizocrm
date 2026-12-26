"use client";

import type { ReactNode, RefObject } from "react";
import { Menu } from "lucide-react";
import { useWorkspace } from "@/components/invizo/layout/workspace-context";
import { useT } from "@/lib/i18n/client";

export function TopBar({
  menuButton,
  menuOpen,
  onToggleMenu,
  children,
}: {
  menuButton: RefObject<HTMLButtonElement | null>;
  menuOpen: boolean;
  onToggleMenu: () => void;
  children?: ReactNode;
}) {
  const t = useT("shell");
  const { name } = useWorkspace();
  return (
    <header className="shell-topbar">
      <button
        ref={menuButton}
        type="button"
        className="shell-icon-btn shell-menu-button"
        data-variant="ghost"
        aria-label={t(menuOpen ? "closeNavigation" : "openNavigation")}
        aria-expanded={menuOpen}
        aria-controls="main-menu"
        onClick={onToggleMenu}
      >
        <Menu size={20} strokeWidth={1.75} aria-hidden />
      </button>
      <span className="shell-topbar-title">{name}</span>
      <div className="shell-topbar-actions">{children}</div>
    </header>
  );
}
