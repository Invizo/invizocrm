"use client";

import { useState } from "react";
import { Field, TextField } from "@/components/invizo/ui/field";
import { Modal } from "@/components/invizo/ui/modal";
import { DialogActions } from "@/components/settings/dialog-actions";
import { request } from "@/lib/http/client";
import { useSave } from "@/lib/http/use-save";
import { useT } from "@/lib/i18n/client";
import type { MatchView } from "@/lib/properties/matches";

/** Two steps: write, then see the finished email. Only the button in the second step sends it. */
export function SendHomes({
  requestId,
  to,
  contact,
  matches,
  onClose,
  onSent,
}: {
  requestId: string;
  to: string;
  contact: string;
  matches: MatchView[];
  onClose: () => void;
  onSent: () => void;
}) {
  const t = useT("properties");
  const [subject, setSubject] = useState(t("sendSubjectDraft", { count: matches.length }));
  const [message, setMessage] = useState(t("sendMessageDraft", { name: contact }));
  const [html, setHtml] = useState<string | null>(null);
  const body = { matchIds: matches.map((match) => match.id), subject, message };
  const preview = useSave(() => request<{ html: string }>(`/api/requests/${requestId}/send/preview`, { body }), {
    quiet: true,
    onDone: (result) => setHtml(result.html),
  });
  const send = useSave(() => request(`/api/requests/${requestId}/send`, { body }), {
    quiet: true,
    done: t("sendDone", { to }),
    refresh: [["matches"], ["timeline"]],
    onDone: onSent,
  });
  if (html !== null)
    return (
      <Modal key="preview" title={t("sendPreviewTitle", { to })} onClose={onClose} maxWidth={680}>
        <p>
          <span className="muted">{t("sendSubject")}:</span> <strong>{subject}</strong>
        </p>
        {/* Without rights: the email can neither run scripts nor open pages here. */}
        <iframe className="mail-preview" title={t("sendPreview")} sandbox="" srcDoc={html} />
        {send.error ? (
          <p className="ui-error" role="alert">
            {send.error.message}
          </p>
        ) : null}
        <div className="ui-actions" data-align="end">
          <button type="button" className="shell-btn" onClick={() => setHtml(null)}>
            {t("sendBack")}
          </button>
          <button type="button" className="shell-btn" data-variant="primary" disabled={send.busy} onClick={() => void send.run()}>
            {t("sendNow")}
          </button>
        </div>
      </Modal>
    );
  return (
    <Modal key="write" title={t("send", { count: matches.length })} onClose={onClose}>
      <form
        className="ui-form"
        noValidate
        onSubmit={(event) => {
          event.preventDefault();
          void preview.run();
        }}
      >
        <TextField
          label={t("sendSubject")}
          value={subject}
          onChange={setSubject}
          maxLength={200}
          error={preview.fields.subject}
        />
        <Field label={t("sendMessage")} hint={t("sendMessageHint")} error={preview.fields.message}>
          {(ids) => (
            <textarea
              {...ids}
              className="ui-input"
              rows={8}
              maxLength={5000}
              value={message}
              onChange={(event) => setMessage(event.target.value)}
            />
          )}
        </Field>
        <ul className="crm-plain">
          {matches.map((match) => (
            <li key={match.id}>{match.property.name}</li>
          ))}
        </ul>
        {preview.error && !Object.keys(preview.fields).length ? (
          <p className="ui-error" role="alert">
            {preview.error.message}
          </p>
        ) : null}
        <DialogActions onClose={onClose} label={t("sendPreview")} disabled={preview.busy} />
      </form>
    </Modal>
  );
}
