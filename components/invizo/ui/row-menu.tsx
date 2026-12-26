"use client";

import { useCallback, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { Ellipsis } from "lucide-react";
import { moveMenuFocus, useDismiss } from "@/components/invizo/layout/use-dismiss";

export type RowAction = { label: string; onSelect: () => void; danger?: boolean };

/** Actions of one row or card. Drawn over the page, so a scrolling table cannot cut it off. */
export function RowMenu({ label, actions }: { label: string; actions: RowAction[] }) {
  const [place, setPlace] = useState<{ top: number; right: number; over: Element } | null>(null);
  const button = useRef<HTMLButtonElement>(null);
  const menu = useRef<HTMLDivElement>(null);
  const close = useCallback(() => setPlace(null), []);
  useDismiss(place !== null, close, menu, button);
  if (actions.length === 0) return null;
  const open = () => {
    const box = button.current!.getBoundingClientRect();
    const height = actions.length * 44 + 10;
    const below = box.bottom + 4 + height < window.innerHeight;
    setPlace({
      top: below ? box.bottom + 4 : Math.max(8, box.top - 4 - height),
      right: Math.max(8, document.documentElement.clientWidth - box.right),
      over: button.current!.closest("dialog") ?? document.body,
    });
    requestAnimationFrame(() => moveMenuFocus(menu.current, "Home"));
  };
  return (
    <>
      <button
        ref={button}
        type="button"
        className="shell-icon-btn"
        data-variant="ghost"
        aria-haspopup="menu"
        aria-expanded={place !== null}
        aria-label={label}
        onPointerDown={(event) => place && event.stopPropagation()}
        onClick={() => (place ? close() : open())}
      >
        <Ellipsis size={18} strokeWidth={1.75} aria-hidden />
      </button>
      {place
        ? createPortal(
            <div
              ref={menu}
              role="menu"
              aria-label={label}
              className="shell-menu"
              style={{ position: "fixed", top: place.top, right: place.right }}
              onKeyDown={(event) => {
                if (moveMenuFocus(menu.current, event.key)) event.preventDefault();
                if (event.key === "Tab") close();
              }}
            >
              {actions.map((action) => (
                <button
                  key={action.label}
                  type="button"
                  role="menuitem"
                  className="shell-menu-item"
                  data-tone={action.danger ? "danger" : undefined}
                  onClick={() => {
                    close();
                    button.current?.focus();
                    action.onSelect();
                  }}
                >
                  {action.label}
                </button>
              ))}
            </div>,
            place.over,
          )
        : null}
    </>
  );
}
