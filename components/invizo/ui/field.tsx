"use client";

import { useId, type ReactNode } from "react";
import { useT } from "@/lib/i18n/client";

export type FieldIds = { id: string; "aria-describedby": string | undefined; "aria-invalid": true | undefined };

/** Label, control, hint and error in one place, tied together for screen readers. */
export function Field({
  label,
  optional,
  hint,
  error,
  children,
}: {
  label: ReactNode;
  optional?: boolean;
  hint?: ReactNode;
  error?: string | null;
  children: (ids: FieldIds) => ReactNode;
}) {
  const t = useT("common");
  const id = useId();
  const described = [hint && `${id}-hint`, error && `${id}-error`].filter(Boolean).join(" ") || undefined;
  return (
    <div className="ui-field">
      <label className="ui-label" htmlFor={id}>
        {label} {optional ? <span>({t("optional")})</span> : null}
      </label>
      {children({ id, "aria-describedby": described, "aria-invalid": error ? true : undefined })}
      {hint ? (
        <p id={`${id}-hint`} className="ui-hint">
          {hint}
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

type TextProps = {
  label: ReactNode;
  value: string;
  onChange: (value: string) => void;
  optional?: boolean;
  hint?: ReactNode;
  error?: string | null;
} & Omit<React.InputHTMLAttributes<HTMLInputElement>, "value" | "onChange">;

export function TextField({ label, value, onChange, optional, hint, error, ...input }: TextProps) {
  return (
    <Field label={label} optional={optional} hint={hint} error={error}>
      {(ids) => (
        <input {...input} {...ids} className="ui-input" value={value} onChange={(event) => onChange(event.target.value)} />
      )}
    </Field>
  );
}

type SelectProps = {
  label: ReactNode;
  value: string;
  onChange: (value: string) => void;
  options: { value: string; label: string }[];
  optional?: boolean;
  hint?: ReactNode;
  error?: string | null;
  disabled?: boolean;
};

export function SelectField({ label, value, onChange, options, optional, hint, error, disabled }: SelectProps) {
  return (
    <Field label={label} optional={optional} hint={hint} error={error}>
      {(ids) => (
        <select
          {...ids}
          className="ui-input"
          value={value}
          disabled={disabled}
          onChange={(event) => onChange(event.target.value)}
        >
          {options.map((option) => (
            <option key={option.value} value={option.value}>
              {option.label}
            </option>
          ))}
        </select>
      )}
    </Field>
  );
}
