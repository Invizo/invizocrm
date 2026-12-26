"use client";

import { C } from "@/lib/invizo/tokens";

export function Toggle({
  checked,
  onChange,
  labelledBy,
}: {
  checked: boolean;
  onChange: (v: boolean) => void;
  /** Id of the text that names the switch. */
  labelledBy?: string;
}) {
  return (
    <button
      type="button"
      role="switch"
      aria-checked={checked}
      aria-labelledby={labelledBy}
      onClick={() => onChange(!checked)}
      // As tall as a finger needs, without pushing its row apart.
      style={{
        ...{ width: 44, height: 44, marginBlock: -9, padding: 0, border: 0, background: "none" },
        ...{ display: "grid", alignItems: "center", cursor: "pointer", flexShrink: 0 },
      }}
    >
      <span
        aria-hidden
        style={{
          ...{ display: "block", boxSizing: "border-box", width: 44, height: 26, padding: 3, borderRadius: 999 },
          background: checked ? C.primary : C.shellBorderStrong,
          transition: "background-color 0.2s",
        }}
      >
        <span
          style={{
            ...{ display: "block", width: 20, height: 20, borderRadius: "50%" },
            background: checked ? C.onPrimary : C.shellSurface,
            transform: checked ? "translateX(18px)" : "none",
            transition: "transform 0.18s",
          }}
        />
      </span>
    </button>
  );
}
