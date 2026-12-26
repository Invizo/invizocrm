"use client";

import Link from "next/link";
import { useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { Once } from "@/components/developers/once";
import { Webhooks } from "@/components/developers/webhooks";
import { useFormat, useWorkspace } from "@/components/invizo/layout/workspace-context";
import { Card } from "@/components/invizo/ui/card";
import { CardHeader } from "@/components/invizo/ui/card-header";
import { askFirst } from "@/components/invizo/ui/confirm";
import { CopyButton } from "@/components/invizo/ui/copy-button";
import { SelectField, TextField } from "@/components/invizo/ui/field";
import { Modal } from "@/components/invizo/ui/modal";
import { PageHeader } from "@/components/invizo/ui/page-header";
import { QueryState } from "@/components/invizo/ui/query-state";
import { Check } from "@/components/settings/check";
import { DialogActions } from "@/components/settings/dialog-actions";
import { PickList } from "@/components/settings/pick-list";
import { API_KEY_DAYS, API_TYPES, type ApiType } from "@/lib/api/choices";
import type { ApiCallView, ApiKeyView } from "@/lib/api/keys";
import { request } from "@/lib/http/client";
import { useSave } from "@/lib/http/use-save";
import { useT } from "@/lib/i18n/client";

const KEYS = ["api-keys"];

export function ApiPage({ address }: { address: string }) {
  const t = useT("developers");
  const { name: workspace } = useWorkspace();
  return (
    <>
      <PageHeader title={t("apiTitle")} subtitle={t("apiBody", { workspace })} />
      <Card>
        <CardHeader>{t("apiStart")}</CardHeader>
        <div className="ui-card-body dev-how">
          <div className="dev-address">
            <span className="ui-label">{t("apiAddress")}</span>
            <code className="dev-code">{address}</code>
            <CopyButton value={address} label={t("apiCopyAddress")} />
          </div>
          <p>{t("apiStartBody")}</p>
          <div className="ui-actions">
            <Link className="shell-btn" href="/developers/api/docs">
              {t("apiDocs")}
            </Link>
            <a className="link" href={`${address}/openapi.json`}>
              {t("apiFile")}
            </a>
          </div>
        </div>
      </Card>
      <Keys />
      <Webhooks />
    </>
  );
}

function Keys() {
  const t = useT("developers");
  const [adding, setAdding] = useState(false);
  const query = useQuery({ queryKey: KEYS, queryFn: () => request<{ keys: ApiKeyView[] }>("/api/developers/keys") });
  return (
    <Card id="keys">
      <CardHeader
        actions={
          <button type="button" className="shell-btn" onClick={() => setAdding(true)}>
            {t("keyAdd")}
          </button>
        }
      >
        {t("keysTitle")}
      </CardHeader>
      <QueryState query={query} what={t("keysTitle")} lines={3}>
        {({ keys }) => (keys.length ? <KeyRows keys={keys} /> : <p className="dev-none">{t("keysNone")}</p>)}
      </QueryState>
      {adding ? <KeyDialog onClose={() => setAdding(false)} /> : null}
    </Card>
  );
}

function KeyRows({ keys }: { keys: ApiKeyView[] }) {
  const t = useT("developers");
  const format = useFormat();
  const [calls, setCalls] = useState<ApiKeyView | null>(null);
  const revoke = useSave((row: ApiKeyView) => request(`/api/developers/keys/${row.id}`, { method: "DELETE" }), {
    done: t("keyRevoked"),
    refresh: [KEYS],
  });
  const until = (row: ApiKeyView) => {
    if (row.state === "revoked") return t("keyState_revoked", { date: format.date(row.revokedAt ?? row.createdAt) });
    if (row.state === "expired") return t("keyState_expired", { date: format.date(row.expiresAt) });
    if (row.state === "owner_left") return t("keyState_owner_left", { name: row.owner.name });
    return t("keyUntil", { date: format.date(row.expiresAt) });
  };
  const list = (shown: ApiKeyView[]) => (
    <ul className="ui-rows">
      {shown.map((row) => (
        <li key={row.id}>
          <span style={{ flex: 1, minWidth: 200 }}>
            <strong style={{ fontWeight: 600, overflowWrap: "anywhere" }}>{row.name}</strong>
            <span className="muted" style={{ display: "block", fontSize: 13 }}>
              {t(row.mayWrite ? "keyChanges" : "keyReads", { types: row.types.map((type) => t(`type_${type}`)).join(", ") })}.
            </span>
            <span className="muted" style={{ display: "block", fontSize: 13 }}>
              {[
                until(row),
                t("keyBy", { name: row.owner.name }),
                t("keyEnd", { end: row.keyEnd }),
                row.lastUsedAt ? t("keyUsed", { ago: format.ago(row.lastUsedAt) }) : t("keyNeverUsed"),
              ].join(". ")}
              .
            </span>
          </span>
          <span className="ui-actions">
            <button type="button" className="shell-btn" data-size="sm" onClick={() => setCalls(row)}>
              {t("keyCalls")}
              <span className="sr-only">: {row.name}</span>
            </button>
            {row.state === "open" || row.state === "owner_left" ? (
              <button
                type="button"
                className="shell-btn"
                data-size="sm"
                disabled={revoke.busy}
                onClick={() =>
                  void askFirst(t("keyRevokeQuestion", { name: row.name }), t("keyRevoke")).then((yes) => yes && revoke.run(row))
                }
              >
                {t("keyRevoke")}
                <span className="sr-only">: {row.name}</span>
              </button>
            ) : null}
          </span>
        </li>
      ))}
    </ul>
  );
  const open = keys.filter((row) => row.state === "open");
  const older = keys.filter((row) => row.state !== "open");
  return (
    <>
      {open.length ? list(open) : null}
      {older.length ? (
        <details className="dev-older">
          <summary>{t("keyOlder", { count: older.length })}</summary>
          {list(older)}
        </details>
      ) : null}
      {calls ? <CallsDialog row={calls} onClose={() => setCalls(null)} /> : null}
    </>
  );
}

function CallsDialog({ row, onClose }: { row: ApiKeyView; onClose: () => void }) {
  const t = useT("developers");
  const format = useFormat();
  const query = useQuery({
    queryKey: [...KEYS, row.id, "calls"],
    queryFn: () => request<{ calls: ApiCallView[] }>(`/api/developers/keys/${row.id}/calls`),
  });
  const outcome = (status: number) => t(status < 400 ? "keyCallDone" : status < 500 ? "keyCallRefused" : "keyCallFailed");
  return (
    <Modal title={t("keyCallsTitle", { name: row.name })} onClose={onClose}>
      <p className="ui-hint">{t("keyCallsBody")}</p>
      <QueryState query={query} what={t("keyCalls")} lines={4}>
        {({ calls }) =>
          calls.length === 0 ? (
            <p>{t("keyCallsNone")}</p>
          ) : (
            <ul className="ui-rows dev-calls">
              {calls.map((call) => (
                <li key={call.id}>
                  <span style={{ flex: 1, minWidth: 0 }}>
                    <code className="dev-code">
                      {call.method} {call.route}
                    </code>
                    <span className="muted" style={{ display: "block", fontSize: 13 }}>
                      {outcome(call.status)} ({call.status}), <time dateTime={call.at}>{format.dateTime(call.at)}</time>
                    </span>
                  </span>
                </li>
              ))}
            </ul>
          )
        }
      </QueryState>
    </Modal>
  );
}

function KeyDialog({ onClose }: { onClose: () => void }) {
  const t = useT("developers");
  const [name, setName] = useState("");
  const [types, setTypes] = useState<string[]>([]);
  const [mayWrite, setMayWrite] = useState(false);
  const [days, setDays] = useState<string>(String(API_KEY_DAYS[1]));
  const [made, setMade] = useState<string | null>(null);
  const save = useSave(
    () => request<{ key: string }>("/api/developers/keys", { body: { name, types, mayWrite, days: Number(days) } }),
    { refresh: [KEYS], onDone: ({ key }) => setMade(key), quiet: true },
  );
  if (made)
    return (
      <Modal title={t("keyOnceTitle")} onClose={onClose} maxWidth={520}>
        <Once intro={t("keyOnce")} values={[{ label: t("keyLabel"), value: made, copy: t("keyCopy") }]} onClose={onClose} />
      </Modal>
    );
  const label = (type: ApiType) => {
    const text = t(`type_${type}`);
    return text.charAt(0).toUpperCase() + text.slice(1);
  };
  return (
    <Modal title={t("keyAdd")} onClose={onClose} maxWidth={500}>
      <form
        className="ui-form"
        onSubmit={(event) => {
          event.preventDefault();
          void save.run();
        }}
      >
        {save.error && !save.fields.name && !save.fields.types ? (
          <div className="ui-notice" data-tone="danger" role="alert">
            {save.error.message}
          </div>
        ) : null}
        <TextField
          label={t("keyName")}
          hint={t("keyNameHint")}
          value={name}
          onChange={setName}
          required
          maxLength={60}
          error={save.fields.name}
        />
        <PickList
          legend={t("keyTypes")}
          items={API_TYPES.map((type) => ({ id: type, name: label(type) }))}
          chosen={types}
          onChange={setTypes}
          empty=""
        />
        {save.fields.types ? (
          <p className="ui-error" role="alert">
            {save.fields.types}
          </p>
        ) : null}
        <Check label={t("keyWrite")} hint={t("keyWriteHint")} checked={mayWrite} onChange={setMayWrite} />
        <SelectField
          label={t("keyDays")}
          value={days}
          onChange={setDays}
          options={API_KEY_DAYS.map((count) => ({ value: String(count), label: t("keyDaysCount", { count }) }))}
          hint={t("keyOwnerNote")}
        />
        <DialogActions onClose={onClose} label={t("keyMake")} disabled={save.busy} />
      </form>
    </Modal>
  );
}
