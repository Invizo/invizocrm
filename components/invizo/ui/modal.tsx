"use client";

import { useEffect, useId, useRef, type ReactNode } from "react";
import { X } from "lucide-react";
import { useT } from "@/lib/i18n/client";

/** A native dialog: focus stays inside, Escape closes, and focus returns to what opened it. */
export function Modal({
  title,
  onClose,
  children,
  maxWidth = 560,
}: {
  title: string;
  onClose: () => void;
  children: ReactNode;
  maxWidth?: number;
}) {
  const t = useT("common");
  const dialog = useRef<HTMLDialogElement>(null);
  const titleId = useId();
  useEffect(() => {
    const opener = document.activeElement as HTMLElement | null;
    const element = dialog.current;
    if (element && !element.open) {
      element.showModal();
      // The browser picks the close button; someone filling a form wants its first field.
      const first = ":is(input:not([type=hidden]), select, textarea)";
      const start = element.querySelector<HTMLElement>(`.ui-dialog-body [data-start] ${first}`);
      (start ?? element.querySelector<HTMLElement>(`.ui-dialog-body ${first}`))?.focus();
    }
    return () => {
      element?.close();
      opener?.focus?.();
    };
  }, []);
  return (
    <dialog
      ref={dialog}
      className="ui-dialog"
      aria-labelledby={titleId}
      style={{ "--dialog-width": `${maxWidth}px` } as React.CSSProperties}
      onCancel={(event) => {
        if (event.target !== event.currentTarget) return;
        event.preventDefault();
        onClose();
      }}
    >
      <div className="ui-dialog-head">
        <h2 id={titleId}>{title}</h2>
        <button type="button" className="shell-icon-btn" data-variant="ghost" aria-label={t("close")} onClick={onClose}>
          <X size={18} strokeWidth={1.75} aria-hidden />
        </button>
      </div>
      <div className="ui-dialog-body">{children}</div>
    </dialog>
  );
}
