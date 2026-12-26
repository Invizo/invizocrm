"use client";

import { useState } from "react";
import { useT } from "@/lib/i18n/client";
import type { Definition } from "@/lib/support-flows/definition";
import { previewBooked, previewPress, previewStart, previewType } from "@/lib/support-flows/preview";

/** Walks the draft in the browser. Nothing is sent: no conversation, lead, notification or count comes of it. */
export function FlowPreview({ definition, titles }: { definition: Definition; titles: Record<string, string> }) {
  const t = useT("supportAdmin");
  const [preview, setPreview] = useState(() => previewStart(definition, titles));
  const [text, setText] = useState("");

  function send(event: React.FormEvent) {
    event.preventDefault();
    const next = previewType(definition, preview, text, titles);
    setPreview(next);
    if (!next.error) setText("");
  }

  return (
    <div className="support-flow-preview">
      <ul aria-live="polite" aria-label={t("flowPreviewConversation")}>
        {preview.lines.map((line, index) => (
          <li key={index} data-from={line.from}>
            {line.from === "visitor" ? <span className="sr-only">{t("flowPreviewVisitor")}</span> : null}
            {line.text}
          </li>
        ))}
      </ul>
      {preview.at?.type === "buttons" ? (
        <div className="support-btn-row" role="group" aria-label={t("flowPreviewButtons")}>
          {preview.at.options.map((option) => (
            <button
              key={option.id}
              type="button"
              className="shell-btn"
              onClick={() => setPreview(previewPress(definition, preview, option.id, titles))}
            >
              {option.label || t("flowPreviewNoLabel")}
            </button>
          ))}
        </div>
      ) : null}
      {preview.at?.type === "viewing" || preview.at?.type === "valuation" ? (
        <div className="support-btn-row">
          <button type="button" className="shell-btn" onClick={() => setPreview(previewBooked(definition, preview, titles))}>
            {t(preview.at.type === "valuation" ? "flowPreviewBookVisit" : "flowPreviewBook")}
          </button>
        </div>
      ) : null}
      {preview.at ? (
        <form className="support-btn-row" onSubmit={send}>
          <input
            className="support-input support-grow"
            aria-label={t("flowPreviewType")}
            placeholder={t("flowPreviewType")}
            value={text}
            onChange={(e) => setText(e.target.value)}
            maxLength={500}
          />
          <button type="submit" className="shell-btn" disabled={!text.trim()}>
            {t("flowPreviewSend")}
          </button>
        </form>
      ) : null}
      {preview.error ? (
        <p role="alert" className="support-field-error">
          {preview.error}
        </p>
      ) : null}
      <div className="support-btn-row">
        <button
          type="button"
          className="shell-btn"
          onClick={() => {
            setPreview(previewStart(definition, titles));
            setText("");
          }}
        >
          {t("flowPreviewStartOver")}
        </button>
        <span className="support-muted">{t("flowPreviewNote")}</span>
      </div>
    </div>
  );
}
