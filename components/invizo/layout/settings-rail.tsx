"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";
import { useEffect, useRef } from "react";
import { useT } from "@/lib/i18n/client";
import { currentPage, type NavPage } from "@/lib/nav/pages";

export function SettingsRail({ pages }: { pages: NavPage[] }) {
  const t = useT("shell");
  const current = currentPage(usePathname(), pages);
  const link = useRef<HTMLAnchorElement>(null);
  useEffect(() => {
    link.current?.scrollIntoView({ block: "nearest", inline: "center" });
  }, [current]);
  return (
    <nav className="settings-rail" aria-label={t("navSettings")}>
      {pages.map((page) => (
        <Link
          key={page.href}
          ref={page === current ? link : undefined}
          href={page.href}
          className="shell-nav-link"
          aria-current={page === current ? "page" : undefined}
        >
          {t(page.label)}
        </Link>
      ))}
    </nav>
  );
}
