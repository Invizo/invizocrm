"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useRef, useState } from "react";
import { BlockEditor, InsertValue } from "@/components/crm/templates/block-editor";
import { MailPreview } from "@/components/crm/templates/mail-preview";
import { TEMPLATES } from "@/components/crm/templates/template-list";
import { Card } from "@/components/invizo/ui/card";
import { CardHeader } from "@/components/invizo/ui/card-header";
import { askFirst } from "@/components/invizo/ui/confirm";
import { Field, SelectField, TextField } from "@/components/invizo/ui/field";
import { PageHeader } from "@/components/invizo/ui/page-header";
import { textLength } from "@/lib/channels/text-length";
import { request } from "@/lib/http/client";
import { useSave } from "@/lib/http/use-save";
import { useT } from "@/lib/i18n/client";
import { fillText, type MailBlock } from "@/lib/templates/blocks";
import { FIELD_NAMES } from "@/lib/templates/fields";
import type { TemplateChannel, TemplateView } from "@/lib/templates/store";
import type { MailPreview as Preview } from "@/lib/templates/write";

export function TemplateEditor({ template, mayShare }: { template: TemplateView | null; mayShare: boolean }) {
  const t = useT("templates");
  const c = useT("common");
  const router = useRouter();
  const [name, setName] = useState(template?.name ?? "");
  const [channel, setChannel] = useState<TemplateChannel>(template?.channel ?? "EMAIL");
  const sms = channel === "SMS";
  const textBox = useRef<HTMLDivElement>(null);
  const [subject, setSubject] = useState(template?.subject ?? "");
  const [blocks, setBlocks] = useState<MailBlock[]>(template?.blocks.length ? template.blocks : [{ type: "text", text: "" }]);
  const [shared, setShared] = useState(template?.shared ?? false);
  const [preview, setPreview] = useState<Preview | null>(null);
  const subjectBox = useRef<HTMLDivElement>(null);
  const show = useSave(() => request<Preview>("/api/templates/preview", { body: { subject, blocks } }), {
    quiet: true,
    onDone: setPreview,
  });
  // A text message is one block of text.
  const text = blocks.find((block) => block.type === "text")?.text ?? "";
  const back = () => router.push("/settings/templates");
  const save = useSave(
    () =>
      request(template ? `/api/templates/${template.id}` : "/api/templates", {
        method: template ? "PUT" : "POST",
        body: { name, channel, subject: sms ? "" : subject, blocks: sms ? [{ type: "text", text }] : blocks, shared },
      }),
    { quiet: true, done: t("saved"), refresh: [TEMPLATES], onDone: back },
  );
  const remove = useSave(() => request(`/api/templates/${template!.id}`, { method: "DELETE" }), {
    done: t("deleted"),
    refresh: [TEMPLATES],
    onDone: back,
  });
  const locked = template !== null && !template.mayEdit;
  const fields = { ...show.fields, ...save.fields };
  const failed = [save.error, show.error].find((error) => error && !Object.keys(error.fields).length);
  return (
    <>
      <p style={{ margin: 0 }}>
        <Link className="link" href="/settings/templates">
          {t("title")}
        </Link>
      </p>
      <PageHeader title={template?.name ?? t("newTitle")} />
      {locked ? (
        <p className="ui-notice" role="status">
          {t("locked")}
        </p>
      ) : null}
      <div className="mail-editor">
        <Card>
          <form
            className="ui-form ui-card-body"
            noValidate
            onSubmit={(event) => {
              event.preventDefault();
              void save.run();
            }}
          >
            <fieldset className="crm-plain ui-form" disabled={locked}>
              <TextField label={t("name")} value={name} onChange={setName} maxLength={120} error={fields.name} />
              {template ? null : (
                <SelectField
                  label={t("channel")}
                  value={channel}
                  options={(["EMAIL", "SMS"] as const).map((value) => ({ value, label: t(`channel_${value}`) }))}
                  onChange={(value) => setChannel(value as TemplateChannel)}
                />
              )}
              {sms ? (
                <div ref={textBox} className="mail-subject">
                  <Field label={t("textText")} hint={<SmsHint text={text} />} error={fields["blocks.0.text"]}>
                    {(ids) => (
                      <textarea
                        {...ids}
                        className="ui-input"
                        rows={6}
                        maxLength={1530}
                        value={text}
                        onChange={(event) => setBlocks([{ type: "text", text: event.target.value }])}
                      />
                    )}
                  </Field>
                  <InsertValue
                    target={() => textBox.current?.querySelector("textarea") ?? null}
                    onChange={(next) => setBlocks([{ type: "text", text: next }])}
                  />
                </div>
              ) : (
                <>
                  <div ref={subjectBox} className="mail-subject">
                    <TextField
                      label={t("subject")}
                      value={subject}
                      onChange={setSubject}
                      maxLength={200}
                      error={fields.subject}
                    />
                    <InsertValue target={() => subjectBox.current?.querySelector("input") ?? null} onChange={setSubject} />
                  </div>
                  <BlockEditor blocks={blocks} onChange={setBlocks} errors={fields} />
                </>
              )}
              {mayShare ? (
                <label className="ui-check">
                  <input type="checkbox" checked={shared} onChange={(event) => setShared(event.target.checked)} />
                  {t("share")}
                </label>
              ) : null}
            </fieldset>
            {failed ? (
              <p className="ui-error" role="alert">
                {failed.message}
              </p>
            ) : null}
            <div className="ui-actions" data-align="end">
              {template && !locked ? (
                <button
                  type="button"
                  className="shell-btn"
                  data-variant="ghost"
                  disabled={remove.busy}
                  onClick={async () => {
                    if (await askFirst(t("deleteQuestion", { name: template.name }), c("delete"))) void remove.run();
                  }}
                >
                  {c("delete")}
                </button>
              ) : null}
              {sms ? null : (
                <button type="button" className="shell-btn" disabled={show.busy} onClick={() => void show.run()}>
                  {t("preview")}
                </button>
              )}
              {locked ? null : (
                <button type="submit" className="shell-btn" data-variant="primary" disabled={save.busy}>
                  {c("save")}
                </button>
              )}
            </div>
          </form>
        </Card>
        <Card>
          <CardHeader>{t("preview")}</CardHeader>
          <div className="ui-card-body" aria-live="polite">
            {sms ? (
              <>
                <p className="ui-hint">{t("previewExample")}</p>
                <p style={{ margin: 0, whiteSpace: "pre-wrap", overflowWrap: "anywhere" }}>{exampleOf(text, t)}</p>
              </>
            ) : preview ? (
              <>
                <p className="ui-hint">{t("previewExample")}</p>
                <MailPreview preview={preview} />
              </>
            ) : (
              <p className="muted" style={{ margin: 0 }}>
                {t("previewNone")}
              </p>
            )}
          </div>
        </Card>
      </div>
    </>
  );
}

/** The text with the example values in place of the names in brackets. */
const exampleOf = (text: string, t: ReturnType<typeof useT<"templates">>) =>
  fillText(
    text,
    Object.fromEntries(FIELD_NAMES.map((name) => [name, t(`example_${name.replace(".", "_")}` as "example_contact_name")])),
  );

function SmsHint({ text }: { text: string }) {
  const t = useT("templates");
  const { parts, unusual } = textLength(text);
  return (
    <>
      {parts ? t("smsParts", { count: parts }) : t("smsHint")}
      {unusual.length ? ` ${t("smsUnusual", { characters: unusual.slice(0, 5).join(" ") })}` : ""}
    </>
  );
}
