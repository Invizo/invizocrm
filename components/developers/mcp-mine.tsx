"use client";

import Link from "next/link";
import { useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { CONNECTIONS_KEY, ConnectionRows, McpTabs } from "@/components/developers/connections";
import { Once } from "@/components/developers/once";
import { useWorkspace } from "@/components/invizo/layout/workspace-context";
import { Card } from "@/components/invizo/ui/card";
import { CardHeader } from "@/components/invizo/ui/card-header";
import { CopyButton } from "@/components/invizo/ui/copy-button";
import { EmptyState } from "@/components/invizo/ui/empty-state";
import { SelectField, TextField } from "@/components/invizo/ui/field";
import { Modal } from "@/components/invizo/ui/modal";
import { PageHeader } from "@/components/invizo/ui/page-header";
import { QueryState } from "@/components/invizo/ui/query-state";
import { Check } from "@/components/settings/check";
import { DialogActions } from "@/components/settings/dialog-actions";
import { KEY_DAYS } from "@/lib/apps/choices";
import type { ConnectionView } from "@/lib/apps/connections";
import { request } from "@/lib/http/client";
import { useSave } from "@/lib/http/use-save";
import { useLocale, useT } from "@/lib/i18n/client";

type Mine = { allowed: boolean; mayConnect: boolean; connections: ConnectionView[] };

/** A person's own page: the address for their AI app, the steps, and the connections they have. */
export function McpMine({
  address,
  admin,
  allowed,
  signInOn,
  admins,
}: {
  address: string;
  admin: boolean;
  allowed: boolean;
  signInOn: boolean;
  /** Who can allow access, named while it is off. */
  admins: string[];
}) {
  const t = useT("apps");
  const locale = useLocale();
  const { name: workspace } = useWorkspace();
  const [making, setMaking] = useState(false);
  const query = useQuery({ queryKey: [...CONNECTIONS_KEY, "mine"], queryFn: () => request<Mine>("/api/apps/connections") });
  const create = (
    <button type="button" className="shell-btn" data-variant="primary" onClick={() => setMaking(true)}>
      {t("mcpCreateKey")}
    </button>
  );
  const names = admins.length ? new Intl.ListFormat(locale, { type: "disjunction" }).format(admins) : "";
  return (
    <>
      <PageHeader title={t("mcpTitle")} subtitle={t("mcpBody", { workspace })} />
      {admin ? <McpTabs current="/developers/mcp" /> : null}
      {allowed ? (
        <Card>
          <CardHeader>{t("mcpHowTitle")}</CardHeader>
          <div className="ui-card-body dev-how">
            <div className="dev-address">
              <span className="ui-label">{t("mcpAddress")}</span>
              <code className="dev-code">{address}</code>
              <CopyButton value={address} label={t("mcpCopyAddress")} />
            </div>
            <ol>
              <li>{t("mcpStep1")}</li>
              {signInOn ? <li>{t("mcpStepBrowser")}</li> : null}
              <li>{t(signInOn ? "mcpStepKey" : "mcpStepKeyOnly")}</li>
            </ol>
            {signInOn ? null : <p className="ui-hint">{t("mcpKeysOnly")}</p>}
          </div>
        </Card>
      ) : (
        <EmptyState
          title={t("mcpOffTitle")}
          body={
            admin
              ? t("mcpOffAdmin", { workspace })
              : names
                ? t("mcpOffBody", { workspace, names })
                : t("mcpOffNobody", { workspace })
          }
          action={
            admin ? (
              <Link className="shell-btn" data-variant="primary" href="/developers/mcp/workspace">
                {t("mcpOffGo")}
              </Link>
            ) : undefined
          }
        />
      )}
      <QueryState query={query} what={t("mcpMine")} lines={3}>
        {({ connections, mayConnect }) =>
          // While access is off there is nothing to offer, but a connection from before can still be ended.
          !allowed && connections.length === 0 ? null : (
            <Card>
              <CardHeader actions={mayConnect && connections.length ? create : null}>{t("mcpMine")}</CardHeader>
              {connections.length === 0 ? (
                <EmptyState title={t("mcpNone")} body={t("mcpNoneBody")} action={mayConnect ? create : undefined} />
              ) : (
                <ConnectionRows rows={connections} />
              )}
            </Card>
          )
        }
      </QueryState>
      {making ? <KeyDialog onClose={() => setMaking(false)} /> : null}
    </>
  );
}

/** Names a key and says how long it lives. The key itself is then shown once. */
function KeyDialog({ onClose }: { onClose: () => void }) {
  const t = useT("apps");
  const [name, setName] = useState("");
  const [days, setDays] = useState("30");
  const [mayChange, setMayChange] = useState(false);
  const [key, setKey] = useState<string | null>(null);
  const save = useSave(
    () => request<{ id: string; key: string }>("/api/apps/connections", { body: { name, days: Number(days), mayChange } }),
    { refresh: [CONNECTIONS_KEY], onDone: (made) => setKey(made.key), quiet: true },
  );
  if (key)
    return (
      <Modal title={t("mcpKeyOnceTitle")} onClose={onClose} maxWidth={520}>
        <Once
          intro={t("mcpKeyOnce")}
          values={[{ label: t("mcpKeyLabel"), value: key, copy: t("mcpCopyKey") }]}
          onClose={onClose}
        />
      </Modal>
    );
  return (
    <Modal title={t("mcpCreateKey")} onClose={onClose} maxWidth={460}>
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
          label={t("mcpKeyName")}
          hint={t("mcpKeyNameHint")}
          value={name}
          onChange={setName}
          required
          maxLength={60}
          error={save.fields.name}
        />
        <SelectField
          label={t("mcpKeyDays")}
          value={days}
          onChange={setDays}
          options={KEY_DAYS.map((count) => ({ value: String(count), label: t(`days_${count}`) }))}
          error={save.fields.days}
        />
        <Check label={t("mayChange")} hint={t("mayChangeHint")} checked={mayChange} onChange={setMayChange} />
        <DialogActions onClose={onClose} label={t("mcpCreateKey")} disabled={save.busy} />
      </form>
    </Modal>
  );
}
