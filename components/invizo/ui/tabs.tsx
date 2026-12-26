"use client";

import Link from "next/link";

/** Tabs that are pages of their own, so each has an address and the back button works. */
export function LinkTabs({
  label,
  tabs,
  current,
}: {
  label: string;
  tabs: { href: string; label: string; count?: number }[];
  current: string;
}) {
  return (
    <nav className="section-tabs" aria-label={label}>
      {tabs.map((tab) => (
        <Link key={tab.href} href={tab.href} className="section-tab" aria-current={tab.href === current ? "page" : undefined}>
          {tab.label}
          {tab.count ? <span className="muted num">{tab.count}</span> : null}
        </Link>
      ))}
    </nav>
  );
}
