"use client";

import { createContext, useContext, useEffect, useId, useState, type KeyboardEvent, type ReactNode } from "react";
import { useT } from "@/lib/i18n/client";
import { initials } from "@/lib/support/format";

export type SaveState = { dirty: boolean; busy: boolean; error: string | null; onSave: () => void; invalid?: boolean };

const HeadingLevel = createContext<1 | 2>(1);

/** Inside a website's Manage page the website name is the page heading, so each section's header drops to a second-level heading. */
export function SectionHeadings({ children }: { children: ReactNode }) {
  return <HeadingLevel.Provider value={2}>{children}</HeadingLevel.Provider>;
}

/** One header for every support page: title, a line of context, and at most one primary action on the right. */
export function PageHeader({
  title,
  sub,
  actions,
  save,
  canEdit = true,
  editors,
}: {
  title: string;
  sub: string;
  actions?: ReactNode;
  save?: SaveState;
  canEdit?: boolean;
  editors?: string;
}) {
  const t = useT("support");
  const Heading = useContext(HeadingLevel) === 2 ? "h2" : "h1";
  return (
    <>
      <header className="support-head">
        <div>
          <Heading>{title}</Heading>
          <p>{sub}</p>
        </div>
        <div className="support-head-actions">
          {actions}
          {save && canEdit ? (
            <>
              {save.error ? (
                <p role="alert" className="support-error">
                  {save.error}
                </p>
              ) : save.dirty ? (
                <span className="support-unsaved">{t("layoutUnsaved")}</span>
              ) : null}
              <button
                type="button"
                className="shell-btn"
                data-variant="primary"
                disabled={!save.dirty || save.busy || save.invalid}
                onClick={save.onSave}
              >
                {save.busy ? t("layoutSaving") : t("layoutSaveChanges")}
              </button>
            </>
          ) : null}
        </div>
      </header>
      {canEdit ? null : (
        <p role="note" className="support-readonly">
          {t("layoutReadOnly", { editors: editors ?? t("layoutEditors") })}
        </p>
      )}
    </>
  );
}

export type TabItem<T extends string> = { id: T; label: string };

/** Tabs for a page with a few views. Arrow keys move between tabs; the panel is the element with the id from tabPanelProps. */
export function PageTabs<T extends string>({
  label,
  name,
  items,
  value,
  onChange,
}: {
  label: string;
  name: string;
  items: readonly TabItem<T>[];
  value: T;
  onChange: (id: T) => void;
}) {
  function onKeyDown(event: KeyboardEvent<HTMLDivElement>) {
    const index = items.findIndex((item) => item.id === value);
    const next =
      event.key === "ArrowRight"
        ? index + 1
        : event.key === "ArrowLeft"
          ? index - 1
          : event.key === "Home"
            ? 0
            : event.key === "End"
              ? items.length - 1
              : null;
    if (next === null) return;
    event.preventDefault();
    const target = items[(next + items.length) % items.length];
    onChange(target.id);
    document.getElementById(`${name}-tab-${target.id}`)?.focus();
  }
  return (
    <div role="tablist" aria-label={label} className="support-tabs" onKeyDown={onKeyDown}>
      {items.map((item) => (
        <button
          key={item.id}
          type="button"
          role="tab"
          id={`${name}-tab-${item.id}`}
          aria-selected={value === item.id}
          aria-controls={`${name}-panel-${item.id}`}
          tabIndex={value === item.id ? 0 : -1}
          className="support-tab"
          onClick={() => onChange(item.id)}
        >
          {item.label}
        </button>
      ))}
    </div>
  );
}

export const tabPanelProps = (name: string, id: string) => ({
  role: "tabpanel" as const,
  id: `${name}-panel-${id}`,
  "aria-labelledby": `${name}-tab-${id}`,
});

export type SectionItem = { id: string; label: string };

/** A list of sections beside the cards of a long form. It scrolls to the chosen card and marks the one in view. */
export function SectionNav({ items, children }: { items: readonly SectionItem[]; children: ReactNode }) {
  const t = useT("support");
  const [current, setCurrent] = useState(items[0]?.id ?? "");
  const ids = items.map((item) => item.id).join(",");

  useEffect(() => {
    const nodes = ids
      .split(",")
      .map((id) => document.getElementById(id))
      .filter((node): node is HTMLElement => Boolean(node));
    // The band near the top of the viewport decides which section counts as current.
    const observer = new IntersectionObserver(
      (entries) => {
        const visible = entries
          .filter((entry) => entry.isIntersecting)
          .sort((a, b) => a.boundingClientRect.top - b.boundingClientRect.top)[0];
        if (visible) setCurrent(visible.target.id);
      },
      { rootMargin: "-72px 0px -55% 0px" },
    );
    nodes.forEach((node) => observer.observe(node));
    return () => observer.disconnect();
  }, [ids]);

  function jump(event: React.MouseEvent, id: string) {
    const target = document.getElementById(id);
    if (!target) return;
    event.preventDefault();
    setCurrent(id);
    target.scrollIntoView({
      behavior: window.matchMedia("(prefers-reduced-motion: reduce)").matches ? "auto" : "smooth",
      block: "start",
    });
    target.focus({ preventScroll: true });
  }

  return (
    <div className="support-sections">
      <nav aria-label={t("layoutSections")} className="support-sections-nav">
        {items.map((item) => (
          <a
            key={item.id}
            href={`#${item.id}`}
            aria-current={current === item.id ? "true" : undefined}
            onClick={(event) => jump(event, item.id)}
          >
            {item.label}
          </a>
        ))}
      </nav>
      <div className="support-sections-body">{children}</div>
    </div>
  );
}

/** A titled block. With canEdit false every control inside is disabled, so pages never repeat role checks per field. */
export function Card({
  id,
  title,
  sub,
  actions,
  canEdit = true,
  children,
}: {
  id?: string;
  title: string;
  sub?: ReactNode;
  actions?: ReactNode;
  canEdit?: boolean;
  children?: ReactNode;
}) {
  const headingId = useId();
  return (
    <section id={id} tabIndex={id ? -1 : undefined} aria-labelledby={headingId} className="support-card">
      <div className="support-card-head">
        <h2 id={headingId}>{title}</h2>
        {actions}
      </div>
      {sub ? <p className="support-muted">{sub}</p> : null}
      {children ? <fieldset disabled={!canEdit}>{children}</fieldset> : null}
    </section>
  );
}

export function StatusChip({
  tone = "off",
  children,
}: {
  tone?: "ok" | "warn" | "danger" | "info" | "off";
  children: ReactNode;
}) {
  return (
    <span className="support-chip" data-tone={tone}>
      {children}
    </span>
  );
}

/** Initials. The name is always beside it, so it is hidden from screen readers. */
export function Avatar({ name, size = 36 }: { name: string; size?: number }) {
  return (
    <span
      aria-hidden
      className="support-avatar"
      style={{ width: size, height: size, fontSize: Math.max(11, Math.round(size / 3)) }}
    >
      {initials(name)}
    </span>
  );
}
