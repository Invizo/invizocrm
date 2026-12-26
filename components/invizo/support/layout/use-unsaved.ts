"use client";

import { useEffect } from "react";
import { useT } from "@/lib/i18n/client";

// Forms with unsaved changes on the page, so a control outside them (the website switcher) can ask before discarding.
let unsavedForms = 0;

export const hasUnsavedChanges = () => unsavedForms > 0;

/** While a form has unsaved changes, closing the tab or following a link asks first. */
export function useUnsavedChanges(dirty: boolean) {
  const question = useT("support")("layoutLeaveUnsaved");
  useEffect(() => {
    if (!dirty) return;
    unsavedForms += 1;
    const onUnload = (event: BeforeUnloadEvent) => event.preventDefault();
    // Capture phase, so the question comes before the router starts the navigation.
    const onClick = (event: MouseEvent) => {
      if (event.defaultPrevented || event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey)
        return;
      const link = (event.target as Element | null)?.closest?.("a[href]") as HTMLAnchorElement | null;
      if (!link || link.target === "_blank" || link.hasAttribute("download")) return;
      const url = new URL(link.href, window.location.href);
      const samePage =
        url.origin === window.location.origin &&
        url.pathname === window.location.pathname &&
        url.search === window.location.search;
      if (samePage || window.confirm(question)) return;
      event.preventDefault();
      event.stopPropagation();
    };
    window.addEventListener("beforeunload", onUnload);
    document.addEventListener("click", onClick, true);
    return () => {
      unsavedForms -= 1;
      window.removeEventListener("beforeunload", onUnload);
      document.removeEventListener("click", onClick, true);
    };
  }, [dirty, question]);
}
