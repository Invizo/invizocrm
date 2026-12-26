"use client";

import { Field } from "@/components/invizo/ui/field";

type Props = { label?: string; error?: string | null } & Omit<React.InputHTMLAttributes<HTMLInputElement>, "className" | "style">;

/** Text field used by the copied support screens. New screens use TextField. */
export function InvizoInput({ label, error, ...input }: Props) {
  if (!label) return <input {...input} className="ui-input" aria-invalid={error ? true : undefined} />;
  return (
    <Field label={label} error={error}>
      {(ids) => <input {...input} {...ids} className="ui-input" />}
    </Field>
  );
}
