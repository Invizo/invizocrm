"use client";

import { useRouter } from "next/navigation";
import { useDeferredValue, useEffect, useId, useRef, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { Search } from "lucide-react";
import { request } from "@/lib/http/client";
import { useT } from "@/lib/i18n/client";
import { searchPages, type FoundPage } from "@/lib/nav/pages";
import type { FoundRecord } from "@/lib/search/types";

const GROUP_NAMES = {
  leads: "navLeads",
  contacts: "navContacts",
  companies: "navCompanies",
  properties: "navProperties",
  requests: "navRequests",
  deals: "sectionDeals",
  mail: "navMail",
} as const satisfies Record<FoundRecord["group"], string>;

type Choice = { href: string; label: string; detail: string; group: string };

/** Cmd K or Ctrl K: finds pages by name, and records the person may see. */
export function QuickSearch({ open, onClose, pages }: { open: boolean; onClose: () => void; pages: FoundPage[] }) {
  const t = useT("shell");
  const router = useRouter();
  const listId = useId();
  const dialog = useRef<HTMLDialogElement>(null);
  const input = useRef<HTMLInputElement>(null);
  const [query, setQuery] = useState("");
  const [active, setActive] = useState(0);
  const wanted = useDeferredValue(query.trim());
  const records = useQuery({
    queryKey: ["quick-search", wanted],
    queryFn: ({ signal }) => request<{ results: FoundRecord[] }>(`/api/search?q=${encodeURIComponent(wanted)}`, { signal }),
    enabled: open && wanted.length >= 2,
    placeholderData: (previous) => previous,
  });

  useEffect(() => {
    const element = dialog.current;
    if (!element) return;
    if (open && !element.open) {
      element.showModal();
      input.current?.select();
    } else if (!open && element.open) element.close();
  }, [open]);

  const found = wanted.length >= 2 ? (records.data?.results ?? []) : [];
  const choices: Choice[] = [
    ...found.map((record) => ({
      href: record.href,
      label: record.label,
      detail: record.detail,
      group: t(GROUP_NAMES[record.group]),
    })),
    ...searchPages(query, pages).map((page) => ({
      href: page.href,
      label: page.label,
      detail: page.section,
      group: t("searchPages"),
    })),
  ];
  const index = Math.min(active, Math.max(0, choices.length - 1));
  const go = (choice: Choice | undefined) => {
    if (!choice) return;
    onClose();
    router.push(choice.href);
  };
  useEffect(() => {
    document.getElementById(`${listId}-${index}`)?.scrollIntoView({ block: "nearest" });
  }, [index, listId]);

  return (
    <dialog
      ref={dialog}
      className="shell-quick-search"
      aria-label={t("searchLabel")}
      onClose={onClose}
      onClick={(event) => event.target === dialog.current && onClose()}
    >
      <div className="shell-quick-search-head">
        <Search size={18} strokeWidth={1.75} aria-hidden />
        <input
          ref={input}
          role="combobox"
          aria-label={t("searchLabel")}
          aria-expanded="true"
          aria-controls={listId}
          aria-autocomplete="list"
          aria-activedescendant={choices.length ? `${listId}-${index}` : undefined}
          className="shell-quick-search-input"
          placeholder={t("searchPlaceholder")}
          autoComplete="off"
          spellCheck={false}
          value={query}
          onChange={(event) => {
            setQuery(event.target.value);
            setActive(0);
          }}
          onKeyDown={(event) => {
            if (event.key === "ArrowDown") setActive(Math.min(index + 1, choices.length - 1));
            else if (event.key === "ArrowUp") setActive(Math.max(index - 1, 0));
            else if (event.key === "Enter") go(choices[index]);
            else return;
            event.preventDefault();
          }}
        />
      </div>
      <ul id={listId} role="listbox" aria-label={t("searchLabel")} className="shell-quick-search-list">
        {choices.map((choice, position) => (
          <SearchRow
            key={choice.href}
            choice={choice}
            heading={choice.group !== choices[position - 1]?.group}
            id={`${listId}-${position}`}
            active={position === index}
            onHover={() => setActive(position)}
            onPick={() => go(choice)}
          />
        ))}
        {choices.length === 0 && !records.isFetching ? (
          <li role="presentation" className="shell-quick-search-group">
            {t("searchNothing", { query: query.trim() })}
          </li>
        ) : null}
      </ul>
      {records.isError && wanted.length >= 2 ? (
        <p role="alert" className="ui-error" style={{ padding: "0 16px 12px" }}>
          {t("searchFailed")}
        </p>
      ) : null}
      <div className="shell-quick-search-foot">
        <span>{t("searchMove")}</span>
        <span>{t("searchOpen")}</span>
        <span>{t("searchClose")}</span>
      </div>
    </dialog>
  );
}

function SearchRow({
  choice,
  heading,
  id,
  active,
  onHover,
  onPick,
}: {
  choice: Choice;
  heading: boolean;
  id: string;
  active: boolean;
  onHover: () => void;
  onPick: () => void;
}) {
  return (
    <>
      {heading ? (
        <li role="presentation" className="shell-quick-search-group">
          {choice.group}
        </li>
      ) : null}
      {/* unslop-anything-ignore clickable-div */}
      <li id={id} role="option" aria-selected={active} className="shell-menu-item" onPointerMove={onHover} onClick={onPick}>
        <span style={{ flex: 1, minWidth: 0, fontWeight: 500 }}>{choice.label}</span>
        <span className="muted" style={{ fontSize: 13 }}>
          {choice.detail}
        </span>
      </li>
    </>
  );
}
