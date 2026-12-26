"use client";

import { useEffect, useRef, useState } from "react";
import styles from "../widget.module.css";
import { Icon } from "./icons";
import type { View, WidgetStrings } from "./shared";

type Props = {
  t: WidgetStrings;
  view: View;
  onView: (view: View) => void;
  helpBase: string;
  /** Absent on our own "Continue this chat" page, where there is no panel to close. */
  onClose?: () => void;
  hasConversation: boolean;
  onPerson: () => void;
  onSolved: () => void;
  patterned?: boolean;
  /** Who answers, under the tabs. */
  children: React.ReactNode;
};

export function TopBar({ t, view, onView, helpBase, onClose, hasConversation, onPerson, onSolved, patterned, children }: Props) {
  const menuButtonRef = useRef<HTMLButtonElement>(null);
  const menuRef = useRef<HTMLDivElement>(null);
  const [menuOpen, setMenuOpen] = useState(false);

  function closeMenu(returnFocus = true) {
    setMenuOpen(false);
    if (returnFocus) menuButtonRef.current?.focus();
  }

  function onMenuKey(event: React.KeyboardEvent<HTMLDivElement>) {
    if (event.key === "Escape") {
      event.preventDefault();
      event.stopPropagation();
      closeMenu();
      return;
    }
    if (event.key !== "ArrowDown" && event.key !== "ArrowUp") return;
    event.preventDefault();
    const items = Array.from(event.currentTarget.querySelectorAll<HTMLElement>('[role="menuitem"]:not([aria-disabled="true"])'));
    const at = items.indexOf(document.activeElement as HTMLElement);
    items[(at + (event.key === "ArrowDown" ? 1 : -1) + items.length) % items.length]?.focus();
  }

  useEffect(() => {
    if (menuOpen) menuRef.current?.querySelector<HTMLElement>('[role="menuitem"]:not([aria-disabled="true"])')?.focus();
  }, [menuOpen]);

  return (
    <header className={`${styles.header} ${patterned ? styles.patterned : ""}`}>
      <div className={styles.bar}>
        <div className={styles.tabs}>
          <button
            type="button"
            className={styles.tab}
            aria-current={view === "messages" ? "page" : undefined}
            onClick={() => onView("messages")}
          >
            {Icon.chat}
            <span>{t.chat}</span>
          </button>
          <button
            type="button"
            className={styles.tab}
            aria-current={view === "home" ? "page" : undefined}
            onClick={() => onView("home")}
          >
            {Icon.search}
            <span>{t.help}</span>
          </button>
        </div>
        <div className={styles.barEnd}>
          <div className={styles.menuWrap}>
            <button
              ref={menuButtonRef}
              type="button"
              className={styles.iconBtn}
              aria-label={t.chatOptions}
              aria-haspopup="menu"
              aria-expanded={menuOpen}
              onClick={() => setMenuOpen((open) => !open)}
            >
              {Icon.dots}
            </button>
            {menuOpen ? (
              <>
                <button
                  type="button"
                  className={styles.menuScrim}
                  aria-label={t.closeMenu}
                  tabIndex={-1}
                  onClick={() => closeMenu(false)}
                />
                <div ref={menuRef} className={styles.menu} role="menu" aria-label={t.chatOptions} onKeyDown={onMenuKey}>
                  <button
                    type="button"
                    role="menuitem"
                    aria-disabled={!hasConversation}
                    title={hasConversation ? undefined : t.sendFirst}
                    onClick={() => {
                      if (!hasConversation) return;
                      closeMenu(false);
                      onPerson();
                    }}
                  >
                    {t.person}
                  </button>
                  {hasConversation ? (
                    <button
                      type="button"
                      role="menuitem"
                      onClick={() => {
                        closeMenu(false);
                        onSolved();
                      }}
                    >
                      {t.solved}
                    </button>
                  ) : null}
                  <a role="menuitem" href={helpBase} target="_blank" rel="noopener noreferrer" onClick={() => closeMenu(false)}>
                    {t.helpCenter}
                  </a>
                </div>
              </>
            ) : null}
          </div>
          {onClose ? (
            <button type="button" className={styles.iconBtn} onClick={onClose} aria-label={t.close} title={t.close}>
              {Icon.close}
            </button>
          ) : null}
        </div>
      </div>
      {children}
    </header>
  );
}
