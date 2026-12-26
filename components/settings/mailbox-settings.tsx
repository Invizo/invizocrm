"use client";

import { useQuery } from "@tanstack/react-query";
import { useState } from "react";
import { MAILBOXES, useMailboxes } from "@/components/crm/mail/shared";
import { useColleagues } from "@/components/crm/records/shared";
import { useFormat, useWorkspace } from "@/components/invizo/layout/workspace-context";
import { Card } from "@/components/invizo/ui/card";
import { CardHeader } from "@/components/invizo/ui/card-header";
import { EmptyState } from "@/components/invizo/ui/empty-state";
import { Field, SelectField, TextField } from "@/components/invizo/ui/field";
import { Modal } from "@/components/invizo/ui/modal";
import { PageHeader } from "@/components/invizo/ui/page-header";
import { QueryState } from "@/components/invizo/ui/query-state";
import { Check } from "@/components/settings/check";
import { DialogActions } from "@/components/settings/dialog-actions";
import { request } from "@/lib/http/client";
import { useSave } from "@/lib/http/use-save";
import { useT } from "@/lib/i18n/client";
import type { MailboxesView, MailboxView } from "@/lib/mailbox/accounts";
import type { MailFolder } from "@/lib/mailbox/client";

const RESULTS = ["connected", "declined", "expired", "rights", "failed", "taken"] as const;
const REFRESH = { refresh: [MAILBOXES, ["mail-threads"]], quiet: true };
type Providers = MailboxesView["providers"];

/** Own and shared mailboxes: connecting, what is read, and who may see it. */
export function MailboxSettings({ result }: { result?: string }) {
  const t = useT("mail");
  const query = useMailboxes();
  const [adding, setAdding] = useState(false);
  const how = RESULTS.find((entry) => entry === result);
  const add = (
    <button type="button" className="shell-btn" data-variant="primary" onClick={() => setAdding(true)}>
      {t("add")}
    </button>
  );
  return (
    <>
      <PageHeader
        title={t("settingsTitle")}
        subtitle={t("settingsBody")}
        actions={query.data?.mailboxes.length ? add : undefined}
      />
      {how ? (
        <p className="ui-notice" role={how === "connected" ? "status" : "alert"}>
          {t(`result_${how}`)}
        </p>
      ) : null}
      <QueryState query={query} what={t("settingsTitle")}>
        {({ mailboxes, providers }) => (
          <>
            {mailboxes.length ? (
              mailboxes.map((mailbox) => <MailboxCard key={mailbox.id} mailbox={mailbox} providers={providers} />)
            ) : (
              <Card>
                <EmptyState title={t("noneTitle")} body={t("noneBody")} action={add} />
              </Card>
            )}
            {adding ? <ConnectDialog providers={providers} onClose={() => setAdding(false)} /> : null}
          </>
        )}
      </QueryState>
    </>
  );
}

function MailboxCard({ mailbox, providers }: { mailbox: MailboxView; providers: Providers }) {
  const t = useT("mail");
  const format = useFormat();
  const [open, setOpen] = useState<"edit" | "again" | "leave" | null>(null);
  const { state, address, provider } = mailbox;
  const close = () => setOpen(null);
  return (
    <Card>
      <CardHeader
        actions={
          mailbox.mine ? (
            <>
              <button type="button" className="shell-btn" data-size="sm" onClick={() => setOpen("edit")}>
                {t("change")}
              </button>
              <button type="button" className="shell-btn" data-size="sm" onClick={() => setOpen("leave")}>
                {t("disconnect")}
              </button>
            </>
          ) : undefined
        }
      >
        <span style={{ overflowWrap: "anywhere" }}>{mailbox.name === address ? address : `${mailbox.name}, ${address}`}</span>
      </CardHeader>
      <div className="crm-pad">
        <p className="muted">
          {[t(provider === "imap" ? "imapName" : provider), mailbox.shared && t("sharedMark")].filter(Boolean).join(", ")}
        </p>
        {state === "broken" || state === "disconnected" ? (
          <div className="ui-notice" role={state === "broken" ? "alert" : "status"}>
            <p>{t(state === "broken" ? "broken" : "disconnectedState")}</p>
            {mailbox.mine ? (
              <div className="ui-actions">
                <button type="button" className="shell-btn" data-variant="primary" onClick={() => setOpen("again")}>
                  {t("again")}
                </button>
              </div>
            ) : null}
          </div>
        ) : (
          <p className="ui-hint" role="status">
            {state === "failing"
              ? `${t("failing")} ${mailbox.problem ?? ""}`
              : mailbox.firstSync || !mailbox.checkedAt
                ? t("waiting")
                : t("works", { when: format.dateTime(mailbox.checkedAt) })}
          </p>
        )}
        {mailbox.mine ? null : <p className="ui-hint">{t("member")}</p>}
      </div>
      {open === "edit" ? <EditDialog mailbox={mailbox} onClose={close} /> : null}
      {open === "leave" ? <LeaveDialog mailbox={mailbox} onClose={close} /> : null}
      {open === "again" ? <ConnectDialog providers={providers} before={mailbox} onClose={close} /> : null}
    </Card>
  );
}

function Problem({ error, fields }: { error: Error | null; fields: Record<string, string> }) {
  return error && !Object.keys(fields).length ? (
    <p className="ui-error" role="alert">
      {error.message}
    </p>
  ) : null;
}

const PORTS = { imap: { tls: "993", starttls: "143" }, smtp: { tls: "465", starttls: "587" } } as const;
type Server = { host: string; port: string; security: "tls" | "starttls" };

function ServerFields({
  kind,
  value,
  onChange,
  fields,
}: {
  kind: "imap" | "smtp";
  value: Server;
  onChange: (value: Server) => void;
  fields: Record<string, string>;
}) {
  const t = useT("mail");
  return (
    <>
      <TextField
        label={t(`${kind}Host`)}
        value={value.host}
        onChange={(host) => onChange({ ...value, host })}
        error={fields[`${kind}.host`]}
        autoCapitalize="none"
        spellCheck={false}
      />
      <div className="ui-form-row">
        <SelectField
          label={t("security")}
          value={value.security}
          onChange={(security) => onChange({ ...value, security: security as "tls", port: PORTS[kind][security as "tls"] })}
          options={(["tls", "starttls"] as const).map((entry) => ({ value: entry, label: t(`security_${entry}`) }))}
        />
        <TextField
          label={t("port")}
          inputMode="numeric"
          value={value.port}
          onChange={(port) => onChange({ ...value, port })}
          error={fields[`${kind}.port`]}
        />
      </div>
    </>
  );
}

function ConnectDialog({ providers, before, onClose }: { providers: Providers; before?: MailboxView; onClose: () => void }) {
  const t = useT("mail");
  const { admin } = useWorkspace();
  const ready = providers.filter((entry) => entry.ready).map((entry) => entry.id);
  const [provider, setProvider] = useState<"google" | "microsoft" | "imap">(before?.provider ?? ready[0] ?? "imap");
  const [shared, setShared] = useState(before?.shared ?? false);
  const [days, setDays] = useState("90");
  const [values, setValues] = useState({ address: before?.address ?? "", user: "", password: "" });
  const [imap, setImap] = useState<Server>({ host: "", port: "993", security: "tls" });
  const [smtp, setSmtp] = useState<Server>({ host: "", port: "465", security: "tls" });
  const own = provider === "imap";
  const save = useSave(
    async () => {
      const start = { shared, days: Number(days) };
      if (!own) {
        const { url } = await request<{ url: string }>("/api/mailboxes/connect", { body: { provider, ...start } });
        window.location.assign(url);
        return;
      }
      const server = (entry: Server) => ({ ...entry, port: Number(entry.port) });
      const user = values.user.trim() || values.address.trim();
      await request("/api/mailboxes", { body: { ...values, user, imap: server(imap), smtp: server(smtp), ...start } });
    },
    { ...REFRESH, done: own ? t("connected") : undefined, onDone: () => own && onClose() },
  );
  const { fields } = save;
  return (
    <Modal title={t(before ? "again" : "add")} onClose={onClose}>
      <form
        className="ui-form"
        noValidate
        onSubmit={(event) => {
          event.preventDefault();
          void save.run();
        }}
      >
        <Problem error={save.error} fields={fields} />
        <SelectField
          label={t("provider")}
          value={provider}
          onChange={(value) => setProvider(value as "imap")}
          options={[...ready, "imap" as const].map((value) => ({ value, label: t(value) }))}
        />
        {own ? (
          <>
            <TextField
              label={t("address")}
              type="email"
              autoComplete="email"
              value={values.address}
              onChange={(address) => setValues({ ...values, address })}
              error={fields.address}
            />
            <TextField
              label={t("password")}
              type="password"
              autoComplete="off"
              hint={t("passwordHint")}
              value={values.password}
              onChange={(password) => setValues({ ...values, password })}
              error={fields.password}
            />
            <TextField
              label={t("user")}
              optional
              autoComplete="off"
              autoCapitalize="none"
              spellCheck={false}
              hint={t("userHint")}
              value={values.user}
              onChange={(user) => setValues({ ...values, user })}
              error={fields.user}
            />
            <ServerFields kind="imap" value={imap} onChange={setImap} fields={fields} />
            <ServerFields kind="smtp" value={smtp} onChange={setSmtp} fields={fields} />
          </>
        ) : null}
        {before ? null : (
          <>
            <SelectField
              label={t("days")}
              value={days}
              onChange={setDays}
              options={(["30", "90", "365", "1825"] as const).map((value) => ({ value, label: t(`days_${value}`) }))}
            />
            {admin ? <Check label={t("shared")} hint={t("sharedHint")} checked={shared} onChange={setShared} /> : null}
          </>
        )}
        <DialogActions onClose={onClose} label={t(own ? "connect" : "goToProvider")} disabled={save.busy} />
      </form>
    </Modal>
  );
}

const lines = (text: string) => [
  ...new Set(
    text
      .split(/[\n,;]+/)
      .map((line) => line.trim().toLowerCase())
      .filter(Boolean),
  ),
];

function EditDialog({ mailbox, onClose }: { mailbox: MailboxView; onClose: () => void }) {
  const t = useT("mail");
  const { shared } = mailbox;
  const [values, setValues] = useState({
    ...{ name: mailbox.name, signature: mailbox.signature, visibility: mailbox.visibility, startOn: mailbox.startOn },
    ...{ memberIds: mailbox.memberIds, makeLeads: mailbox.makeLeads, folders: mailbox.folders },
    privateAddresses: mailbox.privateAddresses.join("\n"),
  });
  const set = (change: Partial<typeof values>) => setValues((current) => ({ ...current, ...change }));
  const colleagues = useColleagues();
  const connected = mailbox.state === "works" || mailbox.state === "failing";
  const folders = useQuery({
    queryKey: ["mailbox-folders", mailbox.id],
    queryFn: () => request<{ folders: MailFolder[] }>(`/api/mailboxes/${mailbox.id}/folders`),
    enabled: connected,
    retry: false,
  });
  const save = useSave(
    () => {
      const { makeLeads, memberIds, privateAddresses, startOn, folders: chosen, ...rest } = values;
      return request(`/api/mailboxes/${mailbox.id}`, {
        method: "PATCH",
        body: {
          ...{ ...rest, privateAddresses: lines(privateAddresses) },
          ...(startOn !== mailbox.startOn && { startOn }),
          ...(chosen.join("\n") !== mailbox.folders.join("\n") && { folders: chosen }),
          ...(shared && { makeLeads, memberIds }),
        },
      });
    },
    { ...REFRESH, done: t("saved"), onDone: onClose },
  );
  const { fields } = save;
  const toggled = (list: string[], id: string, on: boolean) => (on ? [...list, id] : list.filter((entry) => entry !== id));
  return (
    <Modal title={t("editTitle")} onClose={onClose}>
      <form
        className="ui-form"
        noValidate
        onSubmit={(event) => {
          event.preventDefault();
          void save.run();
        }}
      >
        <Problem error={save.error} fields={fields} />
        <TextField
          label={t("name")}
          hint={t("nameHint")}
          value={values.name}
          onChange={(name) => set({ name })}
          maxLength={100}
          error={fields.name}
        />
        <Field label={t("signature")} optional error={fields.signature}>
          {(ids) => (
            <textarea
              {...ids}
              className="ui-input"
              rows={4}
              maxLength={2000}
              value={values.signature}
              onChange={(event) => set({ signature: event.target.value })}
            />
          )}
        </Field>
        <SelectField
          label={t("visibility")}
          value={values.visibility}
          onChange={(visibility) => set({ visibility: visibility as "record" })}
          options={(shared ? (["record", "owner"] as const) : (["record", "team", "owner"] as const)).map((value) => ({
            value,
            label: t(shared && value === "owner" ? "visibilityShared_owner" : `visibility_${value}`),
          }))}
        />
        {shared ? (
          <>
            <fieldset className="crm-checks">
              <legend className="ui-label">{t("members")}</legend>
              {(colleagues.data?.people ?? []).map((person) => (
                <label key={person.id} className="ui-check">
                  <input
                    type="checkbox"
                    checked={values.memberIds.includes(person.id)}
                    onChange={(event) => set({ memberIds: toggled(values.memberIds, person.id, event.target.checked) })}
                  />
                  {person.name}
                </label>
              ))}
            </fieldset>
            <Check
              label={t("makeLeads")}
              hint={t("makeLeadsHint")}
              checked={values.makeLeads}
              onChange={(makeLeads) => set({ makeLeads })}
            />
          </>
        ) : null}
        <TextField
          label={t("startOn")}
          hint={t("startOnHint")}
          type="date"
          value={values.startOn}
          onChange={(startOn) => set({ startOn })}
          error={fields.startOn}
        />
        {folders.data?.folders.length ? (
          <fieldset className="crm-checks">
            <legend className="ui-label">{t("folders")}</legend>
            <p className="ui-hint">{t("foldersHint")}</p>
            {folders.data.folders.map((folder) => (
              <label key={folder.id} className="ui-check">
                <input
                  type="checkbox"
                  checked={values.folders.includes(folder.id)}
                  onChange={(event) => set({ folders: toggled(values.folders, folder.id, event.target.checked) })}
                />
                {folder.name}
              </label>
            ))}
          </fieldset>
        ) : null}
        <Field label={t("privateAddresses")} optional hint={t("privateAddressesHint")} error={fields.privateAddresses}>
          {(ids) => (
            <textarea
              {...ids}
              className="ui-input"
              rows={3}
              value={values.privateAddresses}
              onChange={(event) => set({ privateAddresses: event.target.value })}
            />
          )}
        </Field>
        <DialogActions onClose={onClose} disabled={save.busy} />
      </form>
    </Modal>
  );
}

function LeaveDialog({ mailbox, onClose }: { mailbox: MailboxView; onClose: () => void }) {
  const t = useT("mail");
  const [keep, setKeep] = useState(true);
  const leave = useSave(() => request(`/api/mailboxes/${mailbox.id}`, { method: "DELETE", body: { keep } }), {
    ...{ ...REFRESH, done: t("disconnected"), onDone: onClose },
  });
  return (
    <Modal title={t("disconnectTitle")} onClose={onClose}>
      <form
        className="ui-form"
        onSubmit={(event) => {
          event.preventDefault();
          void leave.run();
        }}
      >
        <Problem error={leave.error} fields={{}} />
        <p>{t("disconnectBody", { address: mailbox.address })}</p>
        <Check label={t("keep")} hint={t("keepHint")} checked={keep} onChange={setKeep} />
        <DialogActions onClose={onClose} label={t("disconnect")} tone="danger" disabled={leave.busy} />
      </form>
    </Modal>
  );
}
