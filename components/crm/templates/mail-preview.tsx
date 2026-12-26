"use client";

import { useState } from "react";
import { useT } from "@/lib/i18n/client";
import type { MailPreview as Preview } from "@/lib/templates/write";

const VIEWS = ["phone", "computer", "plain"] as const;

/** The finished email at the width of a phone and of a computer, and the version without layout. */
export function MailPreview({ preview }: { preview: Preview }) {
  const t = useT("templates");
  const [view, setView] = useState<(typeof VIEWS)[number]>("computer");
  const missing = preview.missing.map((name) =>
    name === "homes" ? t("block_homes") : t(`field_${name.replace(".", "_")}` as "field_contact_name"),
  );
  return (
    <div className="ui-form">
      {missing.length ? (
        <p className="ui-notice" data-tone="warning" role="status">
          {t("missing", { names: missing.join(", ") })}
        </p>
      ) : null}
      <p style={{ margin: 0, overflowWrap: "anywhere" }}>
        <span className="muted">{t("subject")}:</span> <strong>{preview.subject}</strong>
      </p>
      <div className="shell-segment" role="group" aria-label={t("previewAs")}>
        {VIEWS.map((entry) => (
          <button key={entry} type="button" aria-pressed={view === entry} onClick={() => setView(entry)}>
            {t(`preview_${entry}`)}
          </button>
        ))}
      </div>
      {view === "plain" ? (
        <pre className="mail-plain">{preview.text}</pre>
      ) : (
        <div className="mail-frame">
          {/* Without rights: the email can neither run scripts nor open pages here. */}
          <iframe className="mail-preview" data-view={view} title={t(`preview_${view}`)} sandbox="" srcDoc={preview.html} />
        </div>
      )}
    </div>
  );
}
