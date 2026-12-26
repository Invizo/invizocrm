"use client";

/** One yes or no setting with a line that says what it does. */
export function Check({
  label,
  hint,
  checked,
  onChange,
  disabled,
  error,
}: {
  label: string;
  hint?: string;
  checked: boolean;
  onChange: (checked: boolean) => void;
  disabled?: boolean;
  error?: string;
}) {
  return (
    <label className="ui-check">
      <input type="checkbox" checked={checked} disabled={disabled} onChange={(event) => onChange(event.target.checked)} />
      <span>
        {label}
        {hint ? (
          <span className="ui-hint" style={{ display: "block" }}>
            {hint}
          </span>
        ) : null}
        {error ? (
          <span className="ui-error" role="alert" style={{ display: "block" }}>
            {error}
          </span>
        ) : null}
      </span>
    </label>
  );
}
