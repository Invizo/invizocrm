"use client";

import { useQuery } from "@tanstack/react-query";
import { useState } from "react";
import { Field, SelectField } from "@/components/invizo/ui/field";
import { Modal } from "@/components/invizo/ui/modal";
import { QueryState } from "@/components/invizo/ui/query-state";
import type { WhatsappStart } from "@/lib/channels/open-whatsapp";
import { request } from "@/lib/http/client";
import { useSave } from "@/lib/http/use-save";
import { useT } from "@/lib/i18n/client";

type Person = { slug: string; id: string; name: string };

export function OpenWhatsapp(person: Person) {
  const t = useT("channels");
  const [open, setOpen] = useState(false);
  return (
    <>
      <button type="button" className="shell-btn" onClick={() => setOpen(true)}>
        {t("open")}
      </button>
      {open ? (
        <Modal title={t("openFor", { name: person.name })} onClose={() => setOpen(false)}>
          <Write {...person} onClose={() => setOpen(false)} />
        </Modal>
      ) : null}
    </>
  );
}

function Write({ onClose, ...person }: Person & { onClose: () => void }) {
  const t = useT("channels");
  const path = `/api/records/${person.slug}/${person.id}/whatsapp`;
  const start = useQuery({ queryKey: ["open-whatsapp", path], queryFn: () => request<WhatsappStart>(path), gcTime: 0 });
  return (
    <QueryState query={start} what={t("open")}>
      {({ blocked, numbers }) =>
        blocked ? (
          <p role="status">{t(`openBlocked_${blocked}`)}</p>
        ) : (
          <WriteForm numbers={numbers} path={path} name={person.name} onClose={onClose} />
        )
      }
    </QueryState>
  );
}

function WriteForm({ numbers, path, name, onClose }: { numbers: string[]; path: string; name: string; onClose: () => void }) {
  const t = useT("channels");
  const [number, setNumber] = useState(numbers[0]);
  const [text, setText] = useState(t("openStart", { name }));
  const note = useSave(() => request(path, { body: { number, text } }), {
    refresh: [["timeline"]],
    onDone: onClose,
    quiet: true,
  });
  const ready = text.trim() !== "";
  return (
    <div className="ui-form">
      {numbers.length > 1 ? (
        <SelectField
          label={t("openNumber")}
          value={number}
          onChange={setNumber}
          options={numbers.map((value) => ({ value, label: value }))}
        />
      ) : null}
      <Field label={t("openText")} hint={t("openHint")}>
        {(ids) => (
          <textarea
            {...ids}
            className="ui-input"
            rows={5}
            maxLength={2000}
            value={text}
            onChange={(event) => setText(event.target.value)}
          />
        )}
      </Field>
      {note.error ? (
        <p className="ui-error" role="alert">
          {note.error.message}
        </p>
      ) : null}
      <div className="ui-actions" data-align="end">
        <button type="button" className="shell-btn" onClick={onClose}>
          {t("close")}
        </button>
        {ready ? (
          <a
            className="shell-btn"
            data-variant="primary"
            // A real link: a window opened after waiting for the server would be blocked by the browser.
            href={`https://wa.me/${number.slice(1)}?text=${encodeURIComponent(text.trim())}`}
            target="_blank"
            rel="noopener noreferrer"
            onClick={() => void note.run()}
          >
            {t("open")}
          </a>
        ) : null}
      </div>
    </div>
  );
}
