"use client";

import { useState } from "react";
import { Eye, EyeOff } from "lucide-react";
import { Field } from "@/components/invizo/ui/field";
import { useT } from "@/lib/i18n/client";

export function PasswordField({
  label,
  value,
  onChange,
  error,
  hint,
  autoComplete,
}: {
  label: string;
  value: string;
  onChange: (value: string) => void;
  error?: string | null;
  hint?: string;
  autoComplete: "current-password" | "new-password";
}) {
  const t = useT("auth");
  const [shown, setShown] = useState(false);
  return (
    <Field label={label} error={error} hint={hint}>
      {(ids) => (
        <span style={{ position: "relative", display: "block" }}>
          <input
            {...ids}
            className="ui-input"
            style={{ paddingRight: 46 }}
            type={shown ? "text" : "password"}
            value={value}
            required
            autoComplete={autoComplete}
            onChange={(event) => onChange(event.target.value)}
          />
          <button
            type="button"
            className="shell-icon-btn"
            data-variant="ghost"
            style={{ position: "absolute", right: 1, top: "50%", transform: "translateY(-50%)" }}
            aria-pressed={shown}
            aria-label={t("showPassword")}
            onClick={() => setShown(!shown)}
          >
            {shown ? <EyeOff size={17} strokeWidth={1.75} aria-hidden /> : <Eye size={17} strokeWidth={1.75} aria-hidden />}
          </button>
        </span>
      )}
    </Field>
  );
}
