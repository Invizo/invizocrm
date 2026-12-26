"use client";

import Link from "next/link";
import { useQuery } from "@tanstack/react-query";
import { useState } from "react";
import { useFormat } from "@/components/invizo/layout/workspace-context";
import { Card } from "@/components/invizo/ui/card";
import { CardHeader } from "@/components/invizo/ui/card-header";
import { askFirst } from "@/components/invizo/ui/confirm";
import { CopyButton } from "@/components/invizo/ui/copy-button";
import { SelectField, TextField } from "@/components/invizo/ui/field";
import { Modal } from "@/components/invizo/ui/modal";
import { PageHeader } from "@/components/invizo/ui/page-header";
import { QueryState } from "@/components/invizo/ui/query-state";
import { StatusPill } from "@/components/invizo/ui/status-pill";
import { Check } from "@/components/settings/check";
import { DialogActions } from "@/components/settings/dialog-actions";
import { request } from "@/lib/http/client";
import { useSave } from "@/lib/http/use-save";
import { useT } from "@/lib/i18n/client";
import type { MailServiceView, readMailService } from "@/lib/mail/service";

type State = Awaited<ReturnType<typeof readMailService>>;
type Kind = MailServiceView["kind"];
const KEY = ["mail-service"];
const PATH = "/api/mail-service";

export function EmailSettings() {
  const t = useT("sending");
  const query = useQuery({ queryKey: KEY, queryFn: () => request<State>(PATH) });
  return (
    <>
      <PageHeader title={t("emailTitle")} subtitle={t("emailBody")} />
      <QueryState query={query} what={t("emailTitle")}>
        {(state) => (
          <>
            <Service state={state} />
            {state.active?.notices ? <Notices service={state.active} notices={state.active.notices} /> : null}
            <QuietHours key={`${state.quiet.quietFrom}-${state.quiet.quietTo}`} quiet={state.quiet} />
          </>
        )}
      </QueryState>
    </>
  );
}

function Service({ state }: { state: State }) {
  const t = useT("sending");
  const format = useFormat();
  const [editing, setEditing] = useState<MailServiceView | "new" | null>(null);
  const [unchecked, setUnchecked] = useState(false);
  const back = useSave(() => request(PATH, { method: "DELETE" }), { done: t("backDone"), refresh: [KEY] });
  const activate = useSave(() => request(PATH, { method: "PUT" }), { done: t("activated"), refresh: [KEY] });
  const stop = useSave(() => request(`${PATH}/draft`, { method: "DELETE" }), { refresh: [KEY] });
  const { active, draft } = state;
  return (
    <>
      {state.held ? (
        <div className="ui-notice" data-tone="danger" role="status">
          <p>
            <strong>{t("heldTitle")}</strong> {state.held}{" "}
            <Link className="link" href="/settings/outbox">
              {t("heldLink")}
            </Link>
          </p>
        </div>
      ) : null}
      {draft ? (
        <Card>
          <CardHeader>{t("draftTitle")}</CardHeader>
          <div className="ui-card-body ui-form">
            <p>{t("draftBody", { email: state.testTo, service: t(`service_${draft.kind}`) })}</p>
            {unchecked ? <p className="ui-hint">{t("draftUnchecked")}</p> : null}
            <div className="ui-actions">
              <button
                type="button"
                className="shell-btn"
                data-variant="primary"
                disabled={activate.busy}
                onClick={() => void activate.run()}
              >
                {t("draftYes")}
              </button>
              <button type="button" className="shell-btn" onClick={() => setEditing(draft)}>
                {t("draftAgain")}
              </button>
              <button
                type="button"
                className="shell-btn"
                data-variant="ghost"
                disabled={stop.busy}
                onClick={() => void stop.run()}
              >
                {t("draftNo")}
              </button>
            </div>
          </div>
        </Card>
      ) : null}
      <Card>
        <CardHeader
          actions={
            <button type="button" className="shell-btn" data-size="sm" onClick={() => setEditing(active ?? "new")}>
              {t(active ? "change" : "choose")}
            </button>
          }
        >
          {t("service")}
        </CardHeader>
        <div className="ui-card-body ui-form dev-service">
          <dl>
            <Fact label={t("service")}>{t(active ? `service_${active.kind}` : "service_server")}</Fact>
            <Fact label={t("sender")}>{active ? `${active.fromName} <${active.fromEmail}>` : state.serverSender}</Fact>
            {active?.host ? (
              <Fact label={t("server")}>
                {active.host}:{active.port}, {active.userName ?? t("noPassword")}
              </Fact>
            ) : null}
            {active?.secretHint ? <Fact label={t("key")}>{active.secretHint}</Fact> : null}
            {active?.since ? <Fact label={t("since")}>{format.date(active.since)}</Fact> : null}
          </dl>
          {active ? null : <p>{t("serverBody")}</p>}
          <p className="ui-hint">{t("signInNote")}</p>
          {active ? (
            <div>
              <button
                type="button"
                className="shell-btn"
                data-size="sm"
                disabled={back.busy}
                onClick={async () => {
                  if (await askFirst(t("backQuestion"), t("backToServer"))) void back.run();
                }}
              >
                {t("backToServer")}
              </button>
            </div>
          ) : null}
        </div>
      </Card>
      {editing ? (
        <Setup
          from={editing === "new" ? null : editing}
          testTo={state.testTo}
          onClose={() => setEditing(null)}
          onTested={(checked) => setUnchecked(!checked)}
        />
      ) : null}
    </>
  );
}

const Fact = ({ label, children }: { label: string; children: React.ReactNode }) => (
  <div>
    <dt>{label}</dt>
    <dd style={{ overflowWrap: "anywhere" }}>{children}</dd>
  </div>
);

function Setup({
  from,
  testTo,
  onClose,
  onTested,
}: {
  from: MailServiceView | null;
  testTo: string;
  onClose: () => void;
  onTested: (domainChecked: boolean) => void;
}) {
  const t = useT("sending");
  const [values, setValues] = useState({
    kind: from?.kind ?? ("tosend" as Kind),
    fromName: from?.fromName ?? "",
    fromEmail: from?.fromEmail ?? "",
    secret: "",
    host: from?.host ?? "",
    port: String(from?.port ?? 587),
    security: from?.security === "tls" ? "tls" : "starttls",
    userName: from?.userName ?? "",
  });
  const save = useSave(() => request<{ domainChecked: boolean }>(PATH, { body: { ...values, port: Number(values.port) || 0 } }), {
    quiet: true,
    refresh: [KEY],
    onDone: ({ domainChecked }) => {
      onTested(domainChecked);
      onClose();
    },
  });
  const set = (key: keyof typeof values) => (value: string) => setValues((now) => ({ ...now, [key]: value }));
  const smtp = values.kind === "smtp";
  const sameKind = from?.kind === values.kind;
  return (
    <Modal title={t("setupTitle")} onClose={onClose}>
      <form
        className="ui-form"
        onSubmit={(event) => {
          event.preventDefault();
          void save.run();
        }}
      >
        <SelectField
          label={t("kind")}
          value={values.kind}
          onChange={set("kind")}
          options={(["tosend", "resend", "smtp"] as const).map((kind) => ({ value: kind, label: t(`service_${kind}`) }))}
        />
        <TextField
          label={t("fromName")}
          hint={t("fromNameHint")}
          value={values.fromName}
          onChange={set("fromName")}
          required
          maxLength={100}
          error={save.fields.fromName}
        />
        <TextField
          label={t("fromEmail")}
          hint={t(smtp ? "fromEmailHintSmtp" : "fromEmailHint")}
          type="email"
          value={values.fromEmail}
          onChange={set("fromEmail")}
          required
          error={save.fields.fromEmail}
        />
        {smtp ? (
          <>
            <TextField label={t("host")} value={values.host} onChange={set("host")} required error={save.fields.host} />
            <div className="ui-form-row">
              <SelectField
                label={t("security")}
                value={values.security}
                onChange={(security) => setValues((now) => ({ ...now, security, port: security === "tls" ? "465" : "587" }))}
                options={(["starttls", "tls"] as const).map((value) => ({ value, label: t(`security_${value}`) }))}
              />
              <TextField
                label={t("port")}
                inputMode="numeric"
                value={values.port}
                onChange={set("port")}
                required
                error={save.fields.port}
              />
            </div>
            <TextField
              label={t("userName")}
              value={values.userName}
              onChange={set("userName")}
              optional
              autoComplete="off"
              error={save.fields.userName}
            />
          </>
        ) : null}
        <TextField
          label={t(smtp ? "secretPassword" : "secretKey")}
          hint={sameKind ? t("secretKept") : smtp ? undefined : t(`keyHelp_${values.kind as "tosend" | "resend"}`)}
          type="password"
          autoComplete="new-password"
          value={values.secret}
          onChange={set("secret")}
          required={!sameKind && !smtp}
          error={save.fields.secret}
        />
        <p className="ui-hint">{t("sendTestHint", { email: testTo })}</p>
        {save.error && !Object.keys(save.fields).length ? (
          <p className="ui-error" role="alert">
            {save.error.message}
          </p>
        ) : null}
        <DialogActions onClose={onClose} label={t("sendTest")} disabled={save.busy} />
      </form>
    </Modal>
  );
}

function Notices({ service, notices }: { service: MailServiceView; notices: NonNullable<MailServiceView["notices"]> }) {
  const t = useT("sending");
  const c = useT("common");
  const format = useFormat();
  const [secret, setSecret] = useState("");
  const save = useSave(() => request(PATH, { method: "PATCH", body: { hookSecret: secret } }), {
    quiet: true,
    done: t("noticesSaved"),
    refresh: [KEY],
    onDone: () => setSecret(""),
  });
  return (
    <Card>
      <CardHeader>{t("noticesTitle")}</CardHeader>
      <form
        className="ui-card-body ui-form"
        onSubmit={(event) => {
          event.preventDefault();
          void save.run();
        }}
      >
        <p>{t("noticesBody")}</p>
        <div className="dev-address">
          <span className="ui-label">{t("noticesAddress")}</span>
          <code className="dev-code">{notices.address}</code>
          <CopyButton value={notices.address} />
        </div>
        <p className="ui-hint">{t(`noticesHelp_${service.kind === "resend" ? "resend" : "tosend"}`)}</p>
        <TextField
          label={t("noticesSecret")}
          hint={t("noticesSecretHint")}
          type="password"
          autoComplete="off"
          value={secret}
          onChange={setSecret}
          required
          error={save.fields.hookSecret ?? save.error?.message}
        />
        <div className="ui-actions">
          <button type="submit" className="shell-btn" disabled={save.busy || !secret}>
            {c("save")}
          </button>
          <StatusPill tone={notices.ready ? "success" : "warning"}>
            {t(notices.ready ? "noticesReady" : "noticesMissing")}
          </StatusPill>
          <span className="ui-hint">
            {notices.lastAt ? t("noticesLast", { when: format.dateTime(notices.lastAt) }) : t("noticesNever")}
          </span>
        </div>
      </form>
    </Card>
  );
}

const clock = (minutes: number) =>
  `${String(Math.floor(minutes / 60)).padStart(2, "0")}:${String(minutes % 60).padStart(2, "0")}`;
const minutesOf = (value: string): number | null => {
  const [hours, minutes] = value.split(":").map(Number);
  return value && Number.isFinite(hours) && Number.isFinite(minutes) ? hours * 60 + minutes : null;
};

function QuietHours({ quiet }: { quiet: State["quiet"] }) {
  const t = useT("sending");
  const c = useT("common");
  const [on, setOn] = useState(quiet.quietFrom !== null);
  const [from, setFrom] = useState(clock(quiet.quietFrom ?? 21 * 60));
  const [to, setTo] = useState(clock(quiet.quietTo ?? 8 * 60));
  const save = useSave(
    () =>
      request("/api/workspace", {
        method: "PATCH",
        body: on ? { quietFrom: minutesOf(from), quietTo: minutesOf(to) } : { quietFrom: null, quietTo: null },
      }),
    { quiet: true, done: t("quietSaved"), refresh: [KEY] },
  );
  return (
    <Card>
      <CardHeader>{t("quietTitle")}</CardHeader>
      <form
        className="ui-card-body ui-form"
        onSubmit={(event) => {
          event.preventDefault();
          void save.run();
        }}
      >
        <p>{t("quietBody")}</p>
        <Check label={t("quietOn")} checked={on} onChange={setOn} />
        {on ? (
          <div className="ui-form-row">
            <TextField
              label={t("quietFrom")}
              type="time"
              value={from}
              onChange={setFrom}
              required
              error={save.fields.quietFrom}
            />
            <TextField
              label={t("quietTo")}
              type="time"
              value={to}
              onChange={setTo}
              required
              hint={t("quietZone", { zone: quiet.timeZone })}
              error={save.fields.quietTo ?? save.error?.message}
            />
          </div>
        ) : null}
        <div>
          <button type="submit" className="shell-btn" disabled={save.busy}>
            {c("save")}
          </button>
        </div>
      </form>
    </Card>
  );
}
