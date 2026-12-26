"use client";

import { useT } from "@/lib/i18n/client";

export function DialogActions({
  onClose,
  label,
  disabled,
  tone = "primary",
}: {
  onClose: () => void;
  label?: string;
  disabled?: boolean;
  tone?: "primary" | "danger";
}) {
  const c = useT("common");
  return (
    <div className="ui-actions" data-align="end">
      <button type="button" className="shell-btn" onClick={onClose}>
        {c("cancel")}
      </button>
      <button type="submit" className="shell-btn" data-variant={tone} disabled={disabled}>
        {label ?? c("save")}
      </button>
    </div>
  );
}
