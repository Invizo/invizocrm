"use client";

import Link from "next/link";
import { useCallback, useId, useRef, useState } from "react";
import { Check, ChevronsUpDown } from "lucide-react";
import { ThemeChoiceButtons } from "@/components/invizo/layout/theme-choice";
import { moveMenuFocus, useDismiss } from "@/components/invizo/layout/use-dismiss";
import { useWorkspace } from "@/components/invizo/layout/workspace-context";
import { Avatar } from "@/components/invizo/ui/avatar";
import { useToast } from "@/components/invizo/ui/toast";
import { messageOf, request } from "@/lib/http/client";
import { useT } from "@/lib/i18n/client";

/** Bottom of the sidebar: who is signed in, theme, other workspaces and sign out. */
export function AccountMenu({ workspaces, onNavigate }: { workspaces: { id: string; name: string }[]; onNavigate: () => void }) {
  const t = useT("shell");
  const notify = useToast();
  const { id, name, userName, admin, acting } = useWorkspace();
  const [open, setOpen] = useState(false);
  const root = useRef<HTMLDivElement>(null);
  const button = useRef<HTMLButtonElement>(null);
  const menu = useRef<HTMLDivElement>(null);
  const menuId = useId();
  const close = useCallback(() => setOpen(false), []);
  useDismiss(open, close, root, button);

  const openMenu = (edge: "Home" | "End") => {
    setOpen(true);
    requestAnimationFrame(() => moveMenuFocus(menu.current, edge));
  };
  const signOut = async () => {
    try {
      const { to } = await request<{ to: string }>("/api/sign-out", { method: "POST" });
      window.location.assign(to);
    } catch (error) {
      notify(messageOf(error), "error");
    }
  };
  const switchTo = async (workspaceId: string) => {
    try {
      await request("/api/workspace/switch", { body: { workspaceId } });
      window.location.assign("/today");
    } catch (error) {
      notify(messageOf(error), "error");
    }
  };
  return (
    <div ref={root} className="shell-account-wrap">
      <button
        ref={button}
        type="button"
        className="shell-account"
        aria-haspopup="menu"
        aria-expanded={open}
        aria-controls={open ? menuId : undefined}
        aria-label={`${userName} ${t(admin ? "kindADMIN" : "kindREGULAR")}, ${name}. ${t("accountMenuWord")}`}
        data-tooltip={userName}
        onClick={() => (open ? close() : openMenu("Home"))}
        onKeyDown={(event) => {
          if (event.key !== "ArrowDown" && event.key !== "ArrowUp") return;
          event.preventDefault();
          openMenu(event.key === "ArrowDown" ? "Home" : "End");
        }}
      >
        <Avatar name={userName} size={32} />
        <span className="shell-account-text">
          <span className="shell-account-name">{userName}</span>{" "}
          <span className="shell-account-role">
            {t(admin ? "kindADMIN" : "kindREGULAR")}, {name}
          </span>
        </span>
        <ChevronsUpDown size={16} strokeWidth={1.75} aria-hidden className="shell-account-chev" />
      </button>
      {open ? (
        <div
          ref={menu}
          id={menuId}
          role="menu"
          aria-label={t("accountMenu", { name: userName })}
          className="shell-menu shell-account-menu"
          onKeyDown={(event) => {
            if (moveMenuFocus(menu.current, event.key)) event.preventDefault();
          }}
        >
          {workspaces.length > 1 ? (
            <>
              <div className="shell-menu-label">{t("workspaces")}</div>
              {workspaces.map((workspace) => (
                <button
                  key={workspace.id}
                  type="button"
                  role="menuitem"
                  className="shell-menu-item"
                  aria-current={workspace.id === id ? "true" : undefined}
                  onClick={() => void switchTo(workspace.id)}
                >
                  <span style={{ flex: 1 }}>{workspace.name}</span>
                  {workspace.id === id ? <Check size={15} aria-hidden /> : null}
                </button>
              ))}
              <hr />
            </>
          ) : null}
          {acting ? null : (
            <Link
              href="/settings/account"
              role="menuitem"
              className="shell-menu-item"
              onClick={() => {
                close();
                onNavigate();
              }}
            >
              {t("navAccount")}
            </Link>
          )}
          <div className="shell-menu-label">{t("theme")}</div>
          <ThemeChoiceButtons />
          <hr />
          <button type="button" role="menuitem" className="shell-menu-item" onClick={() => void signOut()}>
            {t("signOut")}
          </button>
        </div>
      ) : null}
    </div>
  );
}
