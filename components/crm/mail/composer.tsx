"use client";

import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useEffect, useRef, useState } from "react";
import { DRAFTS, THREAD, THREADS } from "@/components/crm/mail/shared";
import { LinkPicker, type Linked } from "@/components/crm/records/link-picker";
import { useTemplates } from "@/components/crm/templates/template-list";
import { useFormat, useWorkspace } from "@/components/invizo/layout/workspace-context";
import { Card } from "@/components/invizo/ui/card";
import { askFirst } from "@/components/invizo/ui/confirm";
import { Field, SelectField, TextField } from "@/components/invizo/ui/field";
import { QueryState } from "@/components/invizo/ui/query-state";
import { useToast } from "@/components/invizo/ui/toast";
import { request, RequestError } from "@/lib/http/client";
import { useSave } from "@/lib/http/use-save";
import { useT } from "@/lib/i18n/client";
import type { DraftFile, DraftView } from "@/lib/mailbox/drafts";
import { momentFrom, partsOf } from "@/components/crm/calendar/shared";

const LISTS = [DRAFTS, THREADS, THREAD, ["timeline"]];

/** Writing one email. It is kept as a draft all the time, so nothing is lost by leaving the page. */
export function Composer({ id, onClose }: { id: string; onClose: () => void }) {
  const t = useT("mail");
  const notify = useToast();
  const client = useQueryClient();
  const path = `/api/mail/drafts/${id}`;
  const key = ["mail-draft", id];
  const [version, setVersion] = useState(0);
  const wasWaiting = useRef(false);
  const query = useQuery({
    queryKey: key,
    queryFn: async (): Promise<DraftView | null> => {
      try {
        const draft = await request<DraftView>(path);
        wasWaiting.current = draft.state === "waiting";
        return draft;
      } catch (error) {
        // Once it is sent, the draft is gone.
        if (wasWaiting.current && error instanceof RequestError && error.status === 404) return null;
        throw error;
      }
    },
    gcTime: 0,
    refetchOnWindowFocus: false,
    refetchInterval: ({ state: { data } }) =>
      data?.state === "waiting"
        ? data.sendAt && +new Date(data.sendAt) - Date.now() > 60_000
          ? 60_000
          : 2_000
        : data?.files.some((file) => file.state === "checking")
          ? 2_000
          : false,
  });
  const sent = query.data === null;
  useEffect(() => {
    if (!sent) return;
    notify(t("sentDone"));
    for (const queryKey of LISTS) void client.invalidateQueries({ queryKey });
    onClose();
    // Only once, when it turns out to be sent.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [sent]);
  const show = (draft: DraftView, anew: boolean) => {
    wasWaiting.current = draft.state === "waiting";
    client.setQueryData(key, draft);
    if (anew) setVersion((current) => current + 1);
  };
  return (
    <QueryState query={query} what={t("write")}>
      {(draft) =>
        !draft ? null : draft.state === "waiting" ? (
          <Waiting draft={draft} path={path} onBack={(back) => show(back, true)} />
        ) : (
          <WriteForm
            key={version}
            draft={draft}
            path={path}
            onShow={show}
            onAgain={() => void query.refetch()}
            onClose={onClose}
          />
        )
      }
    </QueryState>
  );
}

function Waiting({ draft, path, onBack }: { draft: DraftView; path: string; onBack: (draft: DraftView) => void }) {
  const t = useT("mail");
  const format = useFormat();
  const undo = useSave(() => request<DraftView>(`${path}/send`, { method: "DELETE" }), { refresh: [DRAFTS], onDone: onBack });
  // Only what is planned for later has a time. The rest leaves in a few seconds.
  const later = draft.sendAt !== null;
  return (
    <Card>
      <div className="ui-form crm-pad" role="status">
        <h2 className="crm-heading">{draft.subject || t("noSubject")}</h2>
        <p>{t("to", { names: format.list(draft.to) })}</p>
        <p>{later ? t("waitingUntil", { when: format.dateTime(draft.sendAt!) }) : t("leaving")}</p>
        <div className="ui-actions">
          <button type="button" className="shell-btn" data-variant="primary" disabled={undo.busy} onClick={() => void undo.run()}>
            {t(later ? "stopSending" : "undo")}
          </button>
        </div>
      </div>
    </Card>
  );
}

const addresses = (text: string) => [
  ...new Set(
    text
      .split(/[,;\s]+/)
      .map((part) => part.replace(/^<|>$/g, "").toLowerCase())
      .filter(Boolean),
  ),
];

function WriteForm({
  draft,
  path,
  onShow,
  onAgain,
  onClose,
}: {
  draft: DraftView;
  path: string;
  onShow: (draft: DraftView, anew: boolean) => void;
  onAgain: () => void;
  onClose: () => void;
}) {
  const t = useT("mail");
  const format = useFormat();
  const { timeZone } = useWorkspace();
  const [values, setValues] = useState({
    ...{ to: draft.to.join(", "), cc: draft.cc.join(", "), subject: draft.subject, body: draft.body },
    homes: draft.homes as Linked[],
  });
  const body = JSON.stringify({
    ...{ to: addresses(values.to), cc: addresses(values.cc), subject: values.subject, body: values.body },
    propertyIds: values.homes.map((home) => home.id),
  });
  const [stored, setStored] = useState(body);
  const [later, setLater] = useState(false);
  const [wrongTime, setWrongTime] = useState(false);
  const tomorrow = () => partsOf(new Date(Date.now() + 86_400_000), timeZone).day;
  const [when, setWhen] = useState(() => ({ day: tomorrow(), time: "09:00" }));
  const keep = useSave(
    async () => {
      await request(path, { method: "PATCH", body: JSON.parse(body) as object });
      setStored(body);
    },
    { quiet: true, refresh: [DRAFTS] },
  );
  const gone = useRef(false);
  const runKeep = useRef(keep.run);
  useEffect(() => {
    runKeep.current = keep.run;
  });
  const dirty = body !== stored;
  useEffect(() => {
    if (body === stored) return;
    const timer = setTimeout(() => void runKeep.current(), 800);
    return () => clearTimeout(timer);
  }, [body, stored]);
  // What was typed in the last moment before leaving is kept as well.
  const last = useRef<string | null>(null);
  useEffect(() => {
    last.current = dirty ? body : null;
  });
  useEffect(
    () => () => {
      if (last.current && !gone.current)
        void fetch(path, {
          method: "PATCH",
          headers: { "content-type": "application/json" },
          body: last.current,
          keepalive: true,
        });
    },
    [path],
  );

  const send = useSave(
    async (sendAt: string | null) => {
      if (dirty) {
        await request(path, { method: "PATCH", body: JSON.parse(body) as object });
        setStored(body);
      }
      await request(`${path}/send`, { body: { sendAt } });
      last.current = null;
      return request<DraftView>(path);
    },
    { quiet: true, refresh: [DRAFTS], onDone: (next) => onShow(next, false) },
  );
  const fill = useSave(
    async (templateId: string) => {
      if (dirty) await request(path, { method: "PATCH", body: JSON.parse(body) as object });
      last.current = null;
      return request<DraftView>(`${path}/template`, { body: { templateId } });
    },
    { onDone: (next) => onShow(next, true) },
  );
  const drop = useSave(() => request(path, { method: "DELETE" }), {
    ...{ done: t("discarded"), refresh: LISTS },
    onDone: () => {
      gone.current = true;
      onClose();
    },
  });
  const upload = useSave(
    async (files: File[]) => {
      for (const file of files) {
        const { id, uploadUrl } = await request<{ id: string; uploadUrl: string }>(`${path}/files`, {
          body: { name: file.name, size: file.size },
        });
        const answer = await fetch(uploadUrl, { method: "PUT", body: file });
        if (!answer.ok) throw new Error(`${file.name}: ${answer.status}`);
        await request(`${path}/files/${id}`, { method: "POST" });
      }
    },
    { onDone: onAgain },
  );
  const remove = useSave((file: DraftFile) => request(`${path}/files/${file.id}`, { method: "DELETE" }), { onDone: onAgain });
  const templates = (useTemplates().data?.templates ?? []).filter((entry) => entry.channel === "EMAIL");
  const fields = { ...keep.fields, ...send.fields };
  /** Errors of one address in a list arrive as "to.0". */
  const wrong = (name: string) => Object.entries(fields).find(([key]) => key === name || key.startsWith(`${name}.`))?.[1];
  const set = (change: Partial<typeof values>) => setValues((current) => ({ ...current, ...change }));
  const plain = send.error && !Object.keys(send.fields).length ? send.error.message : null;
  return (
    <Card>
      <form
        className="ui-form crm-pad"
        noValidate
        onSubmit={(event) => {
          event.preventDefault();
          if (!later) return void send.run(null);
          const at = momentFrom(when.day, when.time, timeZone);
          setWrongTime(!at);
          if (at) void send.run(at.toISOString());
        }}
      >
        <p className="muted" style={{ overflowWrap: "anywhere" }}>
          {t("from")}{" "}
          {draft.mailbox.name === draft.mailbox.address
            ? draft.mailbox.address
            : `${draft.mailbox.name} (${draft.mailbox.address})`}
        </p>
        {draft.error ? (
          <p className="ui-notice" data-tone="danger" role="alert">
            {t("notSent", { why: draft.error })}
          </p>
        ) : null}
        <TextField
          label={t("recipients")}
          hint={t("recipientsHint")}
          inputMode="email"
          autoCapitalize="none"
          spellCheck={false}
          value={values.to}
          onChange={(to) => set({ to })}
          error={wrong("to")}
        />
        <TextField
          label={t("copies")}
          optional
          inputMode="email"
          autoCapitalize="none"
          spellCheck={false}
          value={values.cc}
          onChange={(cc) => set({ cc })}
          error={wrong("cc")}
        />
        {templates.length ? (
          <SelectField
            label={t("template")}
            optional
            value=""
            disabled={fill.busy}
            onChange={async (id) => {
              if (id && (await askFirst(t("templateQuestion"), t("templateReplace"), "plain"))) void fill.run(id);
            }}
            options={[
              { value: "", label: t("templateNone") },
              ...templates.map((entry) => ({ value: entry.id, label: entry.name })),
            ]}
          />
        ) : null}
        <TextField
          label={t("subject")}
          value={values.subject}
          onChange={(subject) => set({ subject })}
          maxLength={300}
          error={wrong("subject")}
        />
        <Field label={t("body")} error={wrong("body")}>
          {(ids) => (
            <textarea
              {...ids}
              className="ui-input"
              rows={12}
              maxLength={100_000}
              value={values.body}
              onChange={(event) => set({ body: event.target.value })}
            />
          )}
        </Field>
        {draft.answers ? (
          <p className="ui-hint">{t("answersTo", { name: draft.answers.from, when: format.dateTime(draft.answers.at) })}</p>
        ) : null}
        <LinkPicker
          label={t("homes")}
          slug="properties"
          optional
          value={values.homes}
          onChange={(homes) => set({ homes })}
          error={wrong("propertyIds")}
        />
        <div>
          {draft.files.length ? (
            <ul className="ui-rows" aria-label={t("files")}>
              {draft.files.map((file) => (
                <li key={file.id} style={{ overflowWrap: "anywhere" }}>
                  {file.name}
                  {file.state === "ready" ? "" : `, ${t(`file_${file.state}`)}`}{" "}
                  <button
                    type="button"
                    className="link crm-inline-action"
                    disabled={remove.busy}
                    onClick={() => void remove.run(file)}
                  >
                    {t("removeFile", { name: file.name })}
                  </button>
                </li>
              ))}
            </ul>
          ) : null}
          <label className="ui-label" htmlFor={`${draft.id}-file`}>
            {t("addFile")}
          </label>
          <input
            id={`${draft.id}-file`}
            type="file"
            className="post-file"
            multiple
            disabled={upload.busy}
            onChange={(event) => {
              const files = [...(event.target.files ?? [])];
              event.target.value = "";
              if (files.length) void upload.run(files);
            }}
          />
        </div>
        {later ? (
          <div className="ui-form-row">
            <TextField label={t("sendAtDay")} type="date" value={when.day} onChange={(day) => setWhen({ ...when, day })} />
            <TextField
              label={t("sendAtTime")}
              type="time"
              value={when.time}
              onChange={(time) => setWhen({ ...when, time })}
              error={wrongTime ? t("sendAtWrong") : send.fields.sendAt}
            />
          </div>
        ) : null}
        {plain ? (
          <p className="ui-error" role="alert">
            {plain}
          </p>
        ) : null}
        <p className="ui-hint" aria-live="polite">
          {keep.error ? t("notSaved", { why: keep.error.message }) : t(dirty ? "saving" : "autosaved")}
        </p>
        <div className="ui-actions">
          <button type="submit" className="shell-btn" data-variant="primary" disabled={send.busy || upload.busy}>
            {t(later ? "schedule" : draft.error ? "tryAgain" : "send")}
          </button>
          <button type="button" className="shell-btn" aria-pressed={later} onClick={() => setLater(!later)}>
            {t("sendLater")}
          </button>
          <button
            type="button"
            className="shell-btn"
            disabled={drop.busy}
            onClick={async () => {
              if (await askFirst(t("discardQuestion"), t("discard"))) void drop.run();
            }}
          >
            {t("discard")}
          </button>
        </div>
      </form>
    </Card>
  );
}
