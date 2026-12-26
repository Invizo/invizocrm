"use client";

import { keepPreviousData, useQuery } from "@tanstack/react-query";
import { useId, useState } from "react";
import { X } from "lucide-react";
import { request } from "@/lib/http/client";
import { useT } from "@/lib/i18n/client";
import type { FieldDef } from "@/lib/records/definitions";
import type { RecordView } from "@/lib/records/engine";

export type Linked = { id: string; name: string };

/** Links to other records: type a name, choose from what is found, remove with the cross. */
export function LinkPicker({
  label,
  slug,
  value,
  onChange,
  single,
  optional,
  error,
}: {
  label: string;
  slug: NonNullable<FieldDef["target"]> | "leads";
  value: Linked[];
  onChange: (value: Linked[]) => void;
  /** One record at most: the search closes once it is chosen. */
  single?: boolean;
  optional?: boolean;
  error?: string;
}) {
  const t = useT("records");
  const c = useT("common");
  const id = useId();
  const [typed, setTyped] = useState("");
  const wanted = typed.trim();
  const found = useQuery({
    queryKey: ["link-search", slug, wanted],
    queryFn: () => request<{ rows: RecordView[] }>(`/api/records/${slug}?${new URLSearchParams({ q: wanted })}`),
    enabled: wanted.length > 1,
    placeholderData: keepPreviousData,
  });
  const choices = wanted.length > 1 ? (found.data?.rows ?? []).filter((row) => !value.some((entry) => entry.id === row.id)) : [];
  const full = single && value.length > 0;
  // The button that was pressed disappears, so the keyboard goes on from the field, or from what was chosen.
  const change = (next: Linked[]) => {
    onChange(next);
    setTyped("");
    requestAnimationFrame(() => document.getElementById(id)?.focus());
  };
  return (
    <div className="ui-field">
      <label className="ui-label" htmlFor={id}>
        {label} {optional ? <span>({c("optional")})</span> : null}
      </label>
      {value.length ? (
        <ul className="crm-chosen">
          {value.map((entry) => (
            <li key={entry.id}>
              {entry.name}
              <button
                type="button"
                id={full ? id : undefined}
                className="shell-icon-btn"
                data-variant="ghost"
                aria-label={t("remove", { name: entry.name })}
                onClick={() => change(value.filter((other) => other.id !== entry.id))}
              >
                <X size={16} strokeWidth={1.75} aria-hidden />
              </button>
            </li>
          ))}
        </ul>
      ) : null}
      {full ? null : (
        <input
          id={id}
          className="ui-input"
          placeholder={t(`search_${slug}`)}
          value={typed}
          autoComplete="off"
          aria-invalid={error ? true : undefined}
          aria-describedby={error ? `${id}-error` : undefined}
          onChange={(event) => setTyped(event.target.value)}
        />
      )}
      {choices.length ? (
        <ul className="crm-choices">
          {choices.slice(0, 6).map((row) => (
            <li key={row.id}>
              <button
                type="button"
                className="shell-menu-item"
                onClick={() => change([...value, { id: row.id, name: row.name }])}
              >
                {row.name}
                {slug === "properties" && row.values.area ? <span className="muted">{String(row.values.area)}</span> : null}
              </button>
            </li>
          ))}
        </ul>
      ) : wanted.length > 1 && found.data ? (
        <p className="ui-hint" role="status">
          {t("filteredTitle")}
        </p>
      ) : null}
      {error ? (
        <p id={`${id}-error`} className="ui-error" role="alert">
          {error}
        </p>
      ) : null}
    </div>
  );
}
