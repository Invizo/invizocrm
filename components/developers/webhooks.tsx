"use client";

import Link from "next/link";
import { useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { Once } from "@/components/developers/once";
import { useFormat } from "@/components/invizo/layout/workspace-context";
import { Card } from "@/components/invizo/ui/card";
import { CardHeader } from "@/components/invizo/ui/card-header";
import { askFirst } from "@/components/invizo/ui/confirm";
import { SelectField, TextField } from "@/components/invizo/ui/field";
import { Modal } from "@/components/invizo/ui/modal";
import { QueryState } from "@/components/invizo/ui/query-state";
import { StatusPill, type StatusTone } from "@/components/invizo/ui/status-pill";
import { useToast } from "@/components/invizo/ui/toast";
import { DialogActions } from "@/components/settings/dialog-actions";
import { PickList } from "@/components/settings/pick-list";
import { request } from "@/lib/http/client";
import { useSave } from "@/lib/http/use-save";
import { useT } from "@/lib/i18n/client";
import type { DeliveryView, EndpointView } from "@/lib/support/event-endpoints";
import { RECORD_EVENT_ACTIONS, RECORD_EVENT_KINDS, WEBHOOK_EVENTS } from "@/lib/support/event-types";

const HOOKS = ["webhooks"];
type Loaded = { webhooks: EndpointView[]; websites: { id: number; name: string }[] };
type Secret = { title: string; value: string };

export function Webhooks() {
  const t = useT("developers");
  const [form, setForm] = useState<EndpointView | "new" | null>(null);
  const [secret, setSecret] = useState<Secret | null>(null);
  const query = useQuery({ queryKey: HOOKS, queryFn: () => request<Loaded>("/api/developers/webhooks") });
  return (
    <Card id="webhooks">
      <CardHeader
        actions={
          <button type="button" className="shell-btn" onClick={() => setForm("new")} disabled={!query.data}>
            {t("hookAdd")}
          </button>
        }
      >
        {t("hooksTitle")}
      </CardHeader>
      <p className="dev-none">
        {t("hooksBody")}{" "}
        <Link className="link" href="/developers/api/docs#webhooks">
          {t("hookGuide")}
        </Link>
      </p>
      <QueryState query={query} what={t("hooksTitle")} lines={3}>
        {({ webhooks }) =>
          webhooks.length ? (
            <ul className="ui-rows">
              {webhooks.map((hook) => (
                <HookRow key={hook.id} hook={hook} onEdit={() => setForm(hook)} onSecret={setSecret} />
              ))}
            </ul>
          ) : (
            <p className="dev-none">{t("hooksNone")}</p>
          )
        }
      </QueryState>
      {form && query.data ? (
        <HookDialog
          hook={form === "new" ? null : form}
          websites={query.data.websites}
          onClose={() => setForm(null)}
          onSecret={(value) => {
            setForm(null);
            setSecret({ title: t("hookOnceTitle"), value });
          }}
        />
      ) : null}
      {secret ? (
        <Modal title={secret.title} onClose={() => setSecret(null)} maxWidth={520}>
          <Once
            intro={t("hookOnce")}
            values={[{ label: t("hookSecretLabel"), value: secret.value, copy: t("hookCopySecret") }]}
            onClose={() => setSecret(null)}
          />
        </Modal>
      ) : null}
    </Card>
  );
}

function HookRow({ hook, onEdit, onSecret }: { hook: EndpointView; onEdit: () => void; onSecret: (secret: Secret) => void }) {
  const t = useT("developers");
  const notify = useToast();
  const [log, setLog] = useState(false);
  const path = `/api/developers/webhooks/${hook.id}`;
  const turn = useSave((active: boolean) => request(path, { method: "PATCH", body: { active } }), { refresh: [HOOKS] });
  const remove = useSave(() => request(path, { method: "DELETE" }), { done: t("hookDeleted"), refresh: [HOOKS] });
  const rotate = useSave(() => request<{ secret: string }>(`${path}/rotate`, { method: "POST" }), {
    onDone: ({ secret }) => onSecret({ title: t("hookOnceTitle"), value: secret }),
  });
  const test = useSave(
    () => request<{ ok: boolean; statusCode: number | null; error?: string }>(`${path}/test`, { method: "POST" }),
    {
      refresh: [[...HOOKS, hook.id]],
      onDone: (sent) =>
        sent.ok
          ? notify(t("hookTestDone", { status: String(sent.statusCode) }))
          : notify(t("hookTestFailed", { reason: sent.error ?? "" }), "error"),
    },
  );
  const busy = turn.busy || remove.busy || rotate.busy || test.busy;
  const named = <span className="sr-only">: {hook.name}</span>;
  const button = (label: string, onClick: () => void, danger = false) => (
    <button
      type="button"
      className="shell-btn"
      data-size="sm"
      data-variant={danger ? "danger" : undefined}
      disabled={busy}
      onClick={onClick}
    >
      {label}
      {named}
    </button>
  );
  return (
    <li>
      <span style={{ flex: 1, minWidth: 200 }}>
        <strong style={{ fontWeight: 600, overflowWrap: "anywhere" }}>{hook.name}</strong>{" "}
        <StatusPill tone={hook.active ? "success" : hook.pausedReason ? "warning" : "neutral"}>
          {t(hook.active ? "hookOn" : "hookPaused")}
        </StatusPill>
        <span className="muted" style={{ display: "block", fontSize: 13, overflowWrap: "anywhere" }}>
          {hook.urlHint}, {t("hookEvents", { count: hook.events.length })}
        </span>
        {hook.pausedReason ? (
          <span className="ui-error" style={{ display: "block" }}>
            {hook.pausedReason}
          </span>
        ) : null}
      </span>
      <span className="ui-actions">
        {button(t("hookLog"), () => setLog(true))}
        {button(t("hookTest"), () => void test.run())}
        {button(t("hookEdit"), onEdit)}
        {hook.active ? button(t("hookPause"), () => void turn.run(false)) : button(t("hookTurnOn"), () => void turn.run(true))}
        {button(
          t("hookSecret"),
          () =>
            void askFirst(t("hookSecretQuestion", { name: hook.name }), t("hookSecret")).then((yes) =>
              yes ? rotate.run() : undefined,
            ),
        )}
        {button(
          t("hookDelete"),
          () => void askFirst(t("hookDeleteQuestion", { name: hook.name }), t("hookDelete")).then((yes) => yes && remove.run()),
          true,
        )}
      </span>
      {log ? <LogDialog hook={hook} onClose={() => setLog(false)} /> : null}
    </li>
  );
}

const RESULT: Record<string, StatusTone> = { pending: "neutral", delivered: "success", failed: "warning", blocked: "warning" };

function LogDialog({ hook, onClose }: { hook: EndpointView; onClose: () => void }) {
  const t = useT("developers");
  const format = useFormat();
  const key = [...HOOKS, hook.id];
  const path = `/api/developers/webhooks/${hook.id}/deliveries`;
  const query = useQuery({
    queryKey: key,
    queryFn: () => request<{ deliveries: DeliveryView[] }>(path),
    refetchInterval: (state) => (state.state.data?.deliveries.some((row) => row.status === "pending") ? 5000 : false),
  });
  const again = useSave((row: DeliveryView) => request(`${path}/${row.id}`, { method: "POST" }), {
    done: t("hookAgainDone"),
    refresh: [key],
  });
  return (
    <Modal title={t("hookLogTitle", { name: hook.name })} onClose={onClose} maxWidth={640}>
      <p className="ui-hint">{t("hookLogBody")}</p>
      <QueryState query={query} what={t("hookLog")} lines={4}>
        {({ deliveries }) =>
          deliveries.length === 0 ? (
            <p>{t("hookLogNone")}</p>
          ) : (
            <ul className="ui-rows dev-calls">
              {deliveries.map((row) => (
                <li key={row.id}>
                  <span style={{ flex: 1, minWidth: 0 }}>
                    <code className="dev-code">{row.eventType}</code>
                    {row.isTest ? <span className="muted"> ({t("hookIsTest")})</span> : null}{" "}
                    <StatusPill tone={RESULT[row.status] ?? "neutral"}>
                      {row.status in RESULT ? t(`hookResult_${row.status as "pending"}`) : row.status}
                    </StatusPill>
                    <span className="muted" style={{ display: "block", fontSize: 13, overflowWrap: "anywhere" }}>
                      {[
                        format.dateTime(row.createdAt),
                        row.attempts ? t("hookTries", { count: row.attempts }) : null,
                        row.lastError ?? (row.lastStatusCode ? t("hookAnswered", { status: row.lastStatusCode }) : null),
                        row.nextTryAt ? t("hookNextTry", { date: format.dateTime(row.nextTryAt) }) : null,
                      ]
                        .filter(Boolean)
                        .join(". ")}
                    </span>
                  </span>
                  {row.status !== "pending" && !row.isTest ? (
                    <button
                      type="button"
                      className="shell-btn"
                      data-size="sm"
                      disabled={again.busy}
                      onClick={() => void again.run(row)}
                    >
                      {t("hookAgain")}
                      <span className="sr-only">: {row.eventType}</span>
                    </button>
                  ) : null}
                </li>
              ))}
            </ul>
          )
        }
      </QueryState>
    </Modal>
  );
}

const TALK = WEBHOOK_EVENTS.map((event) => event.type);
const talkKey = (type: (typeof TALK)[number]) => `hookTalk_${type.replace(".", "_")}` as "hookTalk_conversation_created";

function HookDialog({
  hook,
  websites,
  onClose,
  onSecret,
}: {
  hook: EndpointView | null;
  websites: Loaded["websites"];
  onClose: () => void;
  onSecret: (secret: string) => void;
}) {
  const t = useT("developers");
  const [name, setName] = useState(hook?.name ?? "");
  const [url, setUrl] = useState("");
  const [events, setEvents] = useState<string[]>(hook?.events ?? []);
  const [websiteId, setWebsiteId] = useState(hook?.websiteId ? String(hook.websiteId) : "");
  const talks = events.some((type) => (TALK as string[]).includes(type));
  const save = useSave(
    () => {
      const body = { name, events, websiteId: talks && websiteId ? Number(websiteId) : null, ...(url.trim() ? { url } : {}) };
      return hook
        ? request<{ secret?: string }>(`/api/developers/webhooks/${hook.id}`, { method: "PATCH", body })
        : request<{ secret?: string }>("/api/developers/webhooks", { body: { ...body, url } });
    },
    {
      done: t("hookSaved"),
      refresh: [HOOKS],
      quiet: true,
      onDone: ({ secret }) => (secret ? onSecret(secret) : onClose()),
    },
  );
  const kindName = (kind: string) => {
    const text = t(`type_${kind as "lead"}`);
    return text.charAt(0).toUpperCase() + text.slice(1);
  };
  return (
    <Modal title={hook ? t("hookEditTitle", { name: hook.name }) : t("hookAdd")} onClose={onClose} maxWidth={560}>
      <form
        className="ui-form"
        onSubmit={(event) => {
          event.preventDefault();
          void save.run();
        }}
      >
        {save.error && !Object.keys(save.fields).length ? (
          <div className="ui-notice" data-tone="danger" role="alert">
            {save.error.message}
          </div>
        ) : null}
        <TextField
          label={t("hookName")}
          hint={t("hookNameHint")}
          value={name}
          onChange={setName}
          required
          maxLength={60}
          error={save.fields.name}
        />
        <TextField
          label={t("hookUrl")}
          hint={hook ? t("hookUrlSaved", { host: hook.urlHint }) : t("hookUrlHint")}
          type="url"
          value={url}
          onChange={setUrl}
          required={!hook}
          autoComplete="off"
          placeholder="https://example.com/hooks/crm"
          error={save.fields.url}
        />
        <PickList
          legend={t("hookRecords")}
          hint={t("hookRecordsHint")}
          items={RECORD_EVENT_KINDS.flatMap((kind) =>
            RECORD_EVENT_ACTIONS.map((action) => ({
              id: `${kind}.${action}`,
              name: t("hookEvent", { kind: kindName(kind), action: t(`hookAction_${action}`) }),
            })),
          )}
          chosen={events}
          onChange={setEvents}
          empty=""
        />
        <PickList
          legend={t("hookTalk")}
          items={TALK.map((type) => ({ id: type, name: t(talkKey(type)) }))}
          chosen={events}
          onChange={setEvents}
          empty=""
        />
        {save.fields.events ? (
          <p className="ui-error" role="alert">
            {save.fields.events}
          </p>
        ) : null}
        {talks && websites.length ? (
          <SelectField
            label={t("hookWebsite")}
            value={websiteId}
            onChange={setWebsiteId}
            options={[
              { value: "", label: t("hookEveryWebsite") },
              ...websites.map((website) => ({ value: String(website.id), label: website.name })),
            ]}
            error={save.fields.websiteId}
          />
        ) : null}
        <DialogActions onClose={onClose} label={hook ? undefined : t("hookAdd")} disabled={save.busy} />
      </form>
    </Modal>
  );
}
