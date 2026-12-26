"use client";

import { useQuery } from "@tanstack/react-query";
import { useState } from "react";
import { useFormat } from "@/components/invizo/layout/workspace-context";
import { Card } from "@/components/invizo/ui/card";
import { CardHeader } from "@/components/invizo/ui/card-header";
import { askFirst } from "@/components/invizo/ui/confirm";
import { CopyButton } from "@/components/invizo/ui/copy-button";
import { Field, SelectField, TextField } from "@/components/invizo/ui/field";
import { Modal } from "@/components/invizo/ui/modal";
import { PageHeader } from "@/components/invizo/ui/page-header";
import { QueryState } from "@/components/invizo/ui/query-state";
import { RowMenu } from "@/components/invizo/ui/row-menu";
import { StatusPill } from "@/components/invizo/ui/status-pill";
import { Check } from "@/components/settings/check";
import { DialogActions } from "@/components/settings/dialog-actions";
import { request } from "@/lib/http/client";
import { useSave } from "@/lib/http/use-save";
import { useT } from "@/lib/i18n/client";
import type { IntakeView, PortalView } from "@/lib/intake/connections";

const KEY = ["intake"];
const PATH = "/api/intake";
const FIELDS = "{contact.first_name}, {property.name}, {property.link}, {agent.name}, {agency.name}";

export function EnquirySettings() {
  const t = useT("intake");
  const query = useQuery({ queryKey: KEY, queryFn: () => request<IntakeView>(PATH) });
  return (
    <>
      <PageHeader title={t("title")} subtitle={t("body")} />
      <QueryState query={query} what={t("title")}>
        {(view) => (
          <>
            <MailboxCard mailbox={view.mailbox} />
            <AddressCard hook={view.hook} />
            <Portals portals={view.portals} />
            <Answer key={JSON.stringify(view.answer)} answer={view.answer} />
          </>
        )}
      </QueryState>
    </>
  );
}

const Problem = ({ text }: { text: string | null }) =>
  text ? (
    <div className="ui-notice" data-tone="danger" role="status">
      {text}
    </div>
  ) : null;

function MailboxCard({ mailbox }: { mailbox: IntakeView["mailbox"] }) {
  const t = useT("intake");
  const format = useFormat();
  const [editing, setEditing] = useState(false);
  const drop = useSave(() => request(`${PATH}/mailbox`, { method: "DELETE" }), { done: t("mailboxDropped"), refresh: [KEY] });
  const connect = (
    <button type="button" className="shell-btn" data-size="sm" onClick={() => setEditing(true)}>
      {t(mailbox ? "change" : "mailboxConnect")}
    </button>
  );
  return (
    <Card>
      <CardHeader actions={connect}>{t("mailboxTitle")}</CardHeader>
      <div className="ui-card-body ui-form">
        <p>{t("mailboxBody")}</p>
        <Problem text={mailbox?.error ?? null} />
        {mailbox ? (
          <>
            <p>
              <strong>{mailbox.userName}</strong>, {mailbox.host}, {mailbox.folder}
              <br />
              <span className="muted">
                {mailbox.checkedAt ? t("lastCheck", { date: format.dateTime(mailbox.checkedAt) }) : t("neverChecked")}
              </span>
            </p>
            <div className="ui-actions">
              <button
                type="button"
                className="shell-btn"
                disabled={drop.busy}
                onClick={async () => {
                  if (await askFirst(t("mailboxDropQuestion"), t("mailboxDrop"))) void drop.run();
                }}
              >
                {t("mailboxDrop")}
              </button>
            </div>
          </>
        ) : (
          <p className="muted">{t("mailboxNone")}</p>
        )}
      </div>
      {editing ? <MailboxForm mailbox={mailbox} onClose={() => setEditing(false)} /> : null}
    </Card>
  );
}

function MailboxForm({ mailbox, onClose }: { mailbox: IntakeView["mailbox"]; onClose: () => void }) {
  const t = useT("intake");
  const [values, setValues] = useState({
    ...{ host: mailbox?.host ?? "", port: String(mailbox?.port ?? 993), security: mailbox?.security ?? "tls" },
    ...{ userName: mailbox?.userName ?? "", password: "", folder: mailbox?.folder ?? "INBOX" },
  });
  const set = (change: Partial<typeof values>) => setValues({ ...values, ...change });
  const save = useSave(() => request(`${PATH}/mailbox`, { method: "PUT", body: { ...values, port: Number(values.port) } }), {
    done: t("mailboxSaved"),
    refresh: [KEY],
    onDone: onClose,
    quiet: true,
  });
  const { fields } = save;
  return (
    <Modal title={t("mailboxTitle")} onClose={onClose}>
      <form
        className="ui-form"
        onSubmit={(event) => {
          event.preventDefault();
          void save.run();
        }}
      >
        {save.error && !Object.keys(fields).length ? <Problem text={save.error.message} /> : null}
        <TextField
          label={t("host")}
          hint={t("hostHint")}
          value={values.host}
          onChange={(host) => set({ host })}
          error={fields.host}
          autoCapitalize="none"
          spellCheck={false}
        />
        <div className="ui-form-row">
          <SelectField
            label={t("security")}
            value={values.security}
            onChange={(security) => set({ security: security as "tls", port: security === "tls" ? "993" : "143" })}
            options={(["tls", "starttls"] as const).map((value) => ({ value, label: t(`security_${value}`) }))}
          />
          <TextField
            label={t("port")}
            inputMode="numeric"
            value={values.port}
            onChange={(port) => set({ port })}
            error={fields.port}
          />
        </div>
        <TextField
          label={t("userName")}
          value={values.userName}
          onChange={(userName) => set({ userName })}
          error={fields.userName}
          autoComplete="off"
          autoCapitalize="none"
          spellCheck={false}
        />
        <TextField
          label={t("password")}
          type="password"
          hint={mailbox ? t("passwordKept") : undefined}
          value={values.password}
          onChange={(password) => set({ password })}
          error={fields.password}
          autoComplete="new-password"
        />
        <TextField label={t("folder")} value={values.folder} onChange={(folder) => set({ folder })} error={fields.folder} />
        <p className="ui-hint">{t("mailboxStart")}</p>
        <DialogActions onClose={onClose} disabled={save.busy} />
      </form>
    </Modal>
  );
}

function AddressCard({ hook }: { hook: string }) {
  const t = useT("intake");
  const renew = useSave(() => request(PATH, { method: "POST" }), { done: t("addressRenewed"), refresh: [KEY] });
  return (
    <Card>
      <CardHeader>{t("addressTitle")}</CardHeader>
      <div className="ui-card-body ui-form">
        <p>{t("addressBody")}</p>
        <Hook label={t("address")} value={hook} />
        <div className="ui-actions">
          <button
            type="button"
            className="shell-btn"
            disabled={renew.busy}
            onClick={async () => {
              if (await askFirst(t("addressRenewQuestion"), t("addressRenew"))) void renew.run();
            }}
          >
            {t("addressRenew")}
          </button>
        </div>
      </div>
    </Card>
  );
}

const Hook = ({ label, value }: { label: string; value: string }) => (
  <div className="intake-hook">
    <TextField label={label} value={value} onChange={() => undefined} readOnly onFocus={(event) => event.target.select()} />
    <CopyButton value={value} label={label} />
  </div>
);

function Portals({ portals }: { portals: PortalView[] }) {
  const t = useT("intake");
  const format = useFormat();
  const [editing, setEditing] = useState<PortalView | "new" | null>(null);
  const drop = useSave((id: string) => request(`${PATH}/portals/${id}`, { method: "DELETE" }), {
    ...{ done: t("portalDropped"), refresh: [KEY] },
  });
  return (
    <Card>
      <CardHeader
        actions={
          <button type="button" className="shell-btn" data-size="sm" onClick={() => setEditing("new")}>
            {t("portalAdd")}
          </button>
        }
      >
        {t("portalsTitle")}
      </CardHeader>
      <div className="ui-card-body ui-form">
        <p>{t("portalsBody")}</p>
        {portals.length ? (
          <ul className="ui-rows">
            {portals.map((portal) => (
              <li key={portal.id} className="intake-portal">
                <div>
                  <strong>{portal.name}</strong>{" "}
                  <StatusPill tone={portal.error ? "danger" : portal.active ? "success" : "neutral"}>
                    {t(portal.active ? "portalOn" : "portalOff")}
                  </StatusPill>
                  <br />
                  <span className="muted">
                    {portal.lastEnquiryAt ? t("portalLast", { date: format.dateTime(portal.lastEnquiryAt) }) : t("neverChecked")}
                  </span>
                  <Problem text={portal.error} />
                </div>
                <RowMenu
                  label={portal.name}
                  actions={[
                    { label: t("change"), onSelect: () => setEditing(portal) },
                    {
                      label: t("mailboxDrop"),
                      onSelect: async () => {
                        if (await askFirst(t("portalDropQuestion", { name: portal.name }), t("mailboxDrop")))
                          void drop.run(portal.id);
                      },
                    },
                  ]}
                />
              </li>
            ))}
          </ul>
        ) : (
          <p className="muted">{t("portalsNone")}</p>
        )}
      </div>
      {editing ? <PortalForm portal={editing === "new" ? null : editing} onClose={() => setEditing(null)} /> : null}
    </Card>
  );
}

function PortalForm({ portal, onClose }: { portal: PortalView | null; onClose: () => void }) {
  const t = useT("intake");
  const [values, setValues] = useState({
    ...{ name: portal?.name ?? "", pullUrl: portal?.pullUrl ?? "", secret: "", active: portal?.active ?? true },
  });
  const set = (change: Partial<typeof values>) => setValues({ ...values, ...change });
  const save = useSave(
    () => request(`${PATH}/portals${portal ? `/${portal.id}` : ""}`, { method: portal ? "PUT" : "POST", body: values }),
    { done: t("portalSaved"), refresh: [KEY], onDone: onClose, quiet: true },
  );
  const { fields } = save;
  return (
    <Modal title={portal?.name ?? t("portalAdd")} onClose={onClose}>
      <form
        className="ui-form"
        onSubmit={(event) => {
          event.preventDefault();
          void save.run();
        }}
      >
        {save.error && !Object.keys(fields).length ? <Problem text={save.error.message} /> : null}
        <TextField label={t("portalName")} value={values.name} onChange={(name) => set({ name })} error={fields.name} />
        {portal ? <Hook label={t("portalHook")} value={portal.hook} /> : null}
        <TextField
          label={t("portalUrl")}
          optional
          type="url"
          hint={t("portalUrlHint")}
          value={values.pullUrl}
          onChange={(pullUrl) => set({ pullUrl })}
          error={fields.pullUrl}
        />
        {values.pullUrl ? (
          <TextField
            label={t("portalSecret")}
            optional
            type="password"
            autoComplete="off"
            hint={portal?.secretHint ? t("portalSecretKept", { hint: portal.secretHint }) : undefined}
            value={values.secret}
            onChange={(secret) => set({ secret })}
            error={fields.secret}
          />
        ) : null}
        <Check label={t("portalActive")} checked={values.active} onChange={(active) => set({ active })} />
        <DialogActions onClose={onClose} disabled={save.busy} />
      </form>
    </Modal>
  );
}

function Answer({ answer }: { answer: IntakeView["answer"] }) {
  const t = useT("intake");
  const [values, setValues] = useState(answer);
  const save = useSave(() => request(`${PATH}/answer`, { method: "PUT", body: values }), {
    ...{ done: t("answerSaved"), refresh: [KEY] },
  });
  const { fields } = save;
  return (
    <Card>
      <CardHeader>{t("answerTitle")}</CardHeader>
      <form
        className="ui-card-body ui-form"
        onSubmit={(event) => {
          event.preventDefault();
          void save.run();
        }}
      >
        <p>{t("answerBody")}</p>
        <Check
          label={t("answerOn")}
          hint={t("answerOnHint")}
          checked={values.on}
          onChange={(on) => setValues({ ...values, on })}
        />
        <TextField
          label={t("answerSubject")}
          value={values.subject}
          onChange={(subject) => setValues({ ...values, subject })}
          error={fields.subject}
        />
        <Field label={t("answerText")} hint={t("answerFields", { fields: FIELDS })} error={fields.text}>
          {(ids) => (
            <textarea
              {...ids}
              className="ui-input"
              rows={7}
              value={values.text}
              onChange={(event) => setValues({ ...values, text: event.target.value })}
            />
          )}
        </Field>
        <div className="ui-actions" data-align="end">
          <button type="submit" className="shell-btn" data-variant="primary" disabled={save.busy}>
            {t("answerSave")}
          </button>
        </div>
      </form>
    </Card>
  );
}
