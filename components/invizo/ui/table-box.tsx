"use client";

import { useCallback, useState } from "react";

import { useT } from "@/lib/i18n/client";

/** The box around a table. When the table is wider than the box, the keyboard can reach the box and scroll it. */
export function TableBox({ busy, children }: { busy?: boolean; children: React.ReactNode }) {
  const c = useT("common");
  const [scrolls, setScrolls] = useState(false);
  const watch = useCallback((box: HTMLDivElement | null) => {
    if (!box) return;
    const sizes = new ResizeObserver(() =>
      setScrolls(box.scrollWidth > box.clientWidth + 1 || box.scrollHeight > box.clientHeight + 1),
    );
    sizes.observe(box);
    if (box.firstElementChild) sizes.observe(box.firstElementChild);
    return () => sizes.disconnect();
  }, []);
  const reach = scrolls ? { tabIndex: 0, role: "group", "aria-label": c("tableScrolls") } : {};
  return (
    <div ref={watch} className="shell-table-wrap" aria-busy={busy} {...reach}>
      {children}
    </div>
  );
}
