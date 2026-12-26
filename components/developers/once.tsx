"use client";

import { CopyButton } from "@/components/invizo/ui/copy-button";
import { Field } from "@/components/invizo/ui/field";
import { useT } from "@/lib/i18n/client";

/** Values that are shown a single time, such as a new key. Each can be marked and copied. */
export function Once({
  intro,
  values,
  onClose,
}: {
  intro: string;
  values: { label: string; value: string; copy: string }[];
  onClose: () => void;
}) {
  const t = useT("apps");
  return (
    <div className="ui-form">
      <div className="ui-notice" data-tone="warning" role="status">
        {intro}
      </div>
      {values.map((one) => (
        <div key={one.label} className="dev-once">
          <Field label={one.label}>
            {(ids) => (
              <input
                {...ids}
                className="ui-input dev-secret"
                readOnly
                value={one.value}
                spellCheck={false}
                autoComplete="off"
                onFocus={(event) => event.currentTarget.select()}
              />
            )}
          </Field>
          <CopyButton value={one.value} label={one.copy} />
        </div>
      ))}
      <div className="ui-actions" data-align="end">
        <button type="button" className="shell-btn" data-variant="primary" onClick={onClose}>
          {t("mcpDone")}
        </button>
      </div>
    </div>
  );
}
