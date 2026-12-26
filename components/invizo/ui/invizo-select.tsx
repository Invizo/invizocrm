"use client";

import { useId } from "react";

type Props = { label?: string; id?: string } & Omit<React.SelectHTMLAttributes<HTMLSelectElement>, "className" | "style">;

/** Choice field used by the copied support screens. New screens use SelectField. */
export function InvizoSelect({ label, id, children, ...select }: Props) {
  const generated = useId();
  const fieldId = id ?? generated;
  return (
    <div className="ui-field">
      {label ? (
        <label className="ui-label" htmlFor={fieldId}>
          {label}
        </label>
      ) : null}
      <select {...select} id={fieldId} className="ui-input">
        {children}
      </select>
    </div>
  );
}
