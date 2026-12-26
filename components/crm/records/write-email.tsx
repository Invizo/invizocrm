"use client";

import { useQuery } from "@tanstack/react-query";
import { useRouter } from "next/navigation";
import { useState } from "react";
import { useMailboxes } from "@/components/crm/mail/shared";
import type { Linked } from "@/components/crm/records/link-picker";
import { BlockEditor } from "@/components/crm/templates/block-editor";
import { MailPreview } from "@/components/crm/templates/mail-preview";
import { useTemplates } from "@/components/crm/templates/template-list";
import { SelectField, TextField } from "@/components/invizo/ui/field";
import { Modal } from "@/components/invizo/ui/modal";
import { QueryState } from "@/components/invizo/ui/query-state";
import { DialogActions } from "@/components/settings/dialog-actions";
import { request } from "@/lib/http/client";
import { useSave } from "@/lib/http/use-save";
import { useT } from "@/lib/i18n/client";
import type { MailPreview as Preview, MailStart } from "@/lib/templates/write";

type Person = { slug: string; id: string; name: string };

/** Someone with a working mailbox of their own writes from it. Everyone else sends through the workspace's address. */
export function WriteEmail(person: Person) {
  const t = useT("templates");
  const router = useRouter();
  const [open, setOpen] = useState(false);
  const own = useMailboxes().data?.mailboxes.find((box) => box.mine && !box.shared && box.state === "works");
  const begin = useSave(
    () => {
      const record = { type: person.slug === "leads" ? "lead" : "contact", id: person.id };
      return request<{ id: string }>("/api/mail/drafts", { body: { mailboxId: own?.id, record } });
    },
    { onDone: (draft) => router.push(`/mail?draft=${draft.id}`) },
  );
  return (
    <>
      <button type="button" className="shell-btn" disabled={begin.busy} onClick={() => (own ? void begin.run() : setOpen(true))}>
        {t("write")}
      </button>
      {open ? <WriteDialog {...person} onClose={() => setOpen(false)} /> : null}
    </>
  );
}

function WriteDialog({ onClose, ...person }: Person & { onClose: () => void }) {
  const t = useT("templates");
  const templates = (useTemplates().data?.templates ?? []).filter((entry) => entry.channel === "EMAIL");
  const [template, setTemplate] = useState("");
  const start = useQuery({
    queryKey: ["write-email", person.slug, person.id, template],
    queryFn: () =>
      request<MailStart>(
        `/api/records/${person.slug}/${person.id}/email${template ? `?${new URLSearchParams({ template })}` : ""}`,
      ),
    // What was typed must not be replaced while the window is open.
    ...{ staleTime: Infinity, gcTime: 0 },
  });
  return (
    <Modal title={t("writeTo", { name: person.name })} onClose={onClose} maxWidth={720}>
      <QueryState query={start} what={t("write")}>
        {(data) =>
          data.blocked ? (
            <p role="status">{t(`blocked_${data.blocked}`)}</p>
          ) : (
            <div className="ui-form">
              {templates.length ? (
                <SelectField
                  label={t("useTemplate")}
                  hint={t("useTemplateHint")}
                  value={template}
                  onChange={setTemplate}
                  options={[
                    { value: "", label: t("noTemplate") },
                    ...templates.map((entry) => ({ value: entry.id, label: entry.name })),
                  ]}
                />
              ) : null}
              <WriteForm key={template} {...person} start={data} onClose={onClose} />
            </div>
          )
        }
      </QueryState>
    </Modal>
  );
}

/** Two steps: write, then see the finished email. Only the button in the second step sends it. */
function WriteForm({ start, slug, id, onClose }: Person & { start: MailStart; onClose: () => void }) {
  const t = useT("templates");
  const [subject, setSubject] = useState(start.subject);
  const [blocks, setBlocks] = useState(start.blocks);
  const [homes, setHomes] = useState<Linked[]>(start.homes);
  const [preview, setPreview] = useState<Preview | null>(null);
  const path = `/api/records/${slug}/${id}/email`;
  const show = useSave(() => request<Preview>(path, { body: { action: "preview", subject, blocks } }), {
    quiet: true,
    onDone: setPreview,
  });
  const send = useSave(() => request(path, { body: { action: "send", subject, blocks } }), {
    quiet: true,
    done: t("sent", { to: start.to ?? "" }),
    refresh: [["timeline"]],
    onDone: onClose,
  });
  if (preview)
    return (
      <>
        <MailPreview preview={preview} />
        {send.error ? (
          <p className="ui-error" role="alert">
            {send.error.message}
          </p>
        ) : null}
        <div className="ui-actions" data-align="end">
          <button type="button" className="shell-btn" onClick={() => setPreview(null)}>
            {t("backToText")}
          </button>
          <button
            type="button"
            className="shell-btn"
            data-variant="primary"
            disabled={send.busy || preview.missing.length > 0}
            onClick={() => void send.run()}
          >
            {t("sendTo", { to: start.to ?? "" })}
          </button>
        </div>
      </>
    );
  return (
    <form
      className="ui-form"
      noValidate
      onSubmit={(event) => {
        event.preventDefault();
        void show.run();
      }}
    >
      <TextField label={t("subject")} value={subject} onChange={setSubject} maxLength={200} error={show.fields.subject} />
      <BlockEditor blocks={blocks} onChange={setBlocks} errors={show.fields} homes={{ chosen: homes, onChosen: setHomes }} />
      {show.error && !Object.keys(show.fields).length ? (
        <p className="ui-error" role="alert">
          {show.error.message}
        </p>
      ) : null}
      <DialogActions onClose={onClose} label={t("preview")} disabled={show.busy} />
    </form>
  );
}
