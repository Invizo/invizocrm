"use client";

import { useEffect, useId, useRef, useState } from "react";
import { Check, ChevronDown, X, type LucideIcon } from "lucide-react";
import { C } from "@/lib/invizo/tokens";
import { useT } from "@/lib/i18n/client";

export type FilterOption = { value: string; label: string; count?: number };

/**
 * Pill that opens a single-choice list ("Role ▾"). With a value picked it shows
 * "Role: Admin" and a clear button. Keyboard: Enter/Space opens, arrows move, Escape closes.
 */
export function FilterChip({
  label,
  icon: Icon,
  options,
  value,
  onChange,
}: {
  label: string;
  icon?: LucideIcon;
  options: FilterOption[];
  value: string | null;
  onChange: (value: string | null) => void;
}) {
  const t = useT("common");
  const [open, setOpen] = useState(false);
  const [active, setActive] = useState(0);
  const rootRef = useRef<HTMLDivElement>(null);
  const buttonRef = useRef<HTMLButtonElement>(null);
  const listRef = useRef<HTMLUListElement>(null);
  const listId = useId();
  const selected = options.find((option) => option.value === value) ?? null;

  useEffect(() => {
    if (!open) return;
    const onPointer = (event: PointerEvent) => {
      if (!rootRef.current?.contains(event.target as Node)) setOpen(false);
    };
    document.addEventListener("pointerdown", onPointer);
    return () => document.removeEventListener("pointerdown", onPointer);
  }, [open]);

  const openList = () => {
    setActive(
      Math.max(
        0,
        options.findIndex((option) => option.value === value),
      ),
    );
    setOpen(true);
    requestAnimationFrame(() => listRef.current?.focus());
  };

  const pick = (next: string) => {
    onChange(next);
    setOpen(false);
    buttonRef.current?.focus();
  };

  const onKeyDown = (event: React.KeyboardEvent) => {
    if (!open) {
      if (event.key === "ArrowDown") {
        event.preventDefault();
        openList();
      }
      return;
    }
    if (event.key === "Escape") {
      event.preventDefault();
      setOpen(false);
      buttonRef.current?.focus();
    } else if (event.key === "ArrowDown") {
      event.preventDefault();
      setActive((i) => Math.min(i + 1, options.length - 1));
    } else if (event.key === "ArrowUp") {
      event.preventDefault();
      setActive((i) => Math.max(i - 1, 0));
    } else if (event.key === "Enter" || event.key === " ") {
      event.preventDefault();
      const option = options[active];
      if (option) pick(option.value);
    } else if (event.key === "Tab") {
      setOpen(false);
    }
  };

  return (
    <div
      ref={rootRef}
      style={{ position: "relative", display: "inline-flex", alignItems: "center", gap: 4 }}
      onKeyDown={onKeyDown}
    >
      <button
        ref={buttonRef}
        type="button"
        className="shell-chip"
        data-active={selected ? "true" : undefined}
        aria-haspopup="listbox"
        aria-expanded={open}
        aria-controls={open ? listId : undefined}
        onClick={() => (open ? setOpen(false) : openList())}
      >
        {Icon ? <Icon size={14} strokeWidth={1.75} aria-hidden /> : null}
        {selected ? `${label}: ${selected.label}` : label}
        <ChevronDown size={14} strokeWidth={1.75} aria-hidden />
      </button>
      {selected ? (
        <button
          type="button"
          className="shell-icon-btn filter-clear"
          data-variant="ghost"
          aria-label={t("filterClear", { name: label.toLowerCase() })}
          onClick={() => onChange(null)}
        >
          <X size={14} strokeWidth={1.75} aria-hidden />
        </button>
      ) : null}
      {open ? (
        <ul
          ref={listRef}
          id={listId}
          role="listbox"
          tabIndex={-1}
          aria-activedescendant={`${listId}-${active}`}
          aria-label={t("filterBy", { name: label.toLowerCase() })}
          className="shell-menu"
          style={{ top: 36, left: 0, margin: 0, listStyle: "none" }}
        >
          {options.map((option, index) => (
            // unslop-anything-ignore clickable-div
            <li
              key={option.value}
              id={`${listId}-${index}`}
              role="option"
              aria-selected={index === active}
              className="shell-menu-item"
              onPointerEnter={() => setActive(index)}
              onClick={() => pick(option.value)}
            >
              <Check
                size={14}
                strokeWidth={2}
                aria-hidden
                style={{ visibility: option.value === value ? "visible" : "hidden", color: C.primary }}
              />
              <span style={{ flex: 1 }}>{option.label}</span>
              {option.count !== undefined ? <span style={{ fontSize: 12, color: C.shellMuted }}>{option.count}</span> : null}
            </li>
          ))}
        </ul>
      ) : null}
    </div>
  );
}
