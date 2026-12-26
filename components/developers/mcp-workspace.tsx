"use client";

import { useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { CONNECTIONS_KEY, ConnectionRows, McpTabs } from "@/components/developers/connections";
import { Once } from "@/components/developers/once";
import { useWorkspace } from "@/components/invizo/layout/workspace-context";
import { Card } from "@/components/invizo/ui/card";
import { CardHeader } from "@/components/invizo/ui/card-header";
import { askFirst } from "@/components/invizo/ui/confirm";
import { Field, SelectField, TextField } from "@/components/invizo/ui/field";
import { Modal } from "@/components/invizo/ui/modal";
import { PageHeader } from "@/components/invizo/ui/page-header";
import { QueryState } from "@/components/invizo/ui/query-state";
import { Check } from "@/components/settings/check";
import { DialogActions } from "@/components/settings/dialog-actions";
import { PickList } from "@/components/settings/pick-list";
import { useRoles } from "@/components/settings/queries";
import type { AppView } from "@/lib/apps/agree";
import { SECRET_WAYS, type SecretWay } from "@/lib/apps/choices";
import type { AppAccessView, ConnectionView } from "@/lib/apps/connections";
import { request } from "@/lib/http/client";
import { useSave } from "@/lib/http/use-save";
import { useT } from "@/lib/i18n/client";

const ACCESS_KEY = ["app-access"];
const APPS_KEY = ["registered-apps"];

/** For admins: the switch for the whole workspace, everyone's connections and the registered apps. */
export function McpWorkspace({ signInOn }: { signInOn: boolean }) {
  const t = useT("apps");
  const { name: workspace } = useWorkspace();
  const access = useQuery({ queryKey: ACCESS_KEY, queryFn: () => request<AppAccessView>("/api/apps/access") });
  const roles = useRoles();
  const all = useQuery({
    queryKey: [...CONNECTIONS_KEY, "all"],
    queryFn: () => request<{ connections: ConnectionView[] }>("/api/apps/connections?all=1"),
  });
  const endAll = useSave(() => request<{ ended: number }>("/api/apps/connections/end-all", { method: "POST" }), {
    done: ({ ended }) => t("wsEndedAll", { count: ended }),
    refresh: [CONNECTIONS_KEY, APPS_KEY],
  });
  const open = all.data?.connections.filter((row) => row.state === "open").length ?? 0;
  return (
    <>
      <PageHeader title={t("mcpTitle")} subtitle={t("mcpBody", { workspace })} />
      <McpTabs current="/developers/mcp/workspace" />
      <Card>
        <CardHeader>{t("wsAccessTitle")}</CardHeader>
        <div className="ui-card-body">
          <QueryState query={access} what={t("wsAccessTitle")} lines={3}>
            {(saved) => (
              <QueryState query={roles} what={t("wsRoles")} lines={3}>
                {(data) => <AccessForm key={JSON.stringify(saved)} saved={saved} roles={data.roles} />}
              </QueryState>
            )}
          </QueryState>
        </div>
      </Card>
      <Card>
        <CardHeader
          actions={
            open ? (
              <button
                type="button"
                className="shell-btn"
                data-variant="danger"
                disabled={endAll.busy}
                onClick={() =>
                  void askFirst(t("wsEndAllQuestion", { count: open }), t("wsEndAll")).then((yes) => {
                    if (yes) void endAll.run();
                  })
                }
              >
                {t("wsEndAll")}
              </button>
            ) : null
          }
        >
          {t("wsAllTitle")}
        </CardHeader>
        <QueryState query={all} what={t("wsAllTitle")} lines={3}>
          {({ connections }) =>
            connections.length === 0 ? (
              <p className="dev-none">{t("wsAllNone")}</p>
            ) : (
              <ConnectionRows rows={connections} everyone />
            )
          }
        </QueryState>
      </Card>
      <RegisteredApps signInOn={signInOn} />
    </>
  );
}

function AccessForm({ saved, roles }: { saved: AppAccessView; roles: { id: string; name: string }[] }) {
  const t = useT("apps");
  const [allowed, setAllowed] = useState(saved.allowed);
  const [roleIds, setRoleIds] = useState(saved.roleIds);
  const save = useSave(() => request("/api/apps/access", { method: "PUT", body: { allowed, roleIds } }), {
    done: t("wsSaved"),
    refresh: [ACCESS_KEY, CONNECTIONS_KEY],
  });
  return (
    <form
      className="ui-form"
      onSubmit={(event) => {
        event.preventDefault();
        void save.run();
      }}
    >
      <Check label={t("wsAllow")} hint={t("wsAllowHint")} checked={allowed} onChange={setAllowed} />
      {allowed && roles.length ? (
        <PickList legend={t("wsRoles")} hint={t("wsRolesHint")} items={roles} chosen={roleIds} onChange={setRoleIds} empty="" />
      ) : null}
      <div className="ui-actions">
        <SaveButton busy={save.busy} />
      </div>
    </form>
  );
}

function SaveButton({ busy }: { busy: boolean }) {
  const c = useT("common");
  return (
    <button type="submit" className="shell-btn" data-variant="primary" disabled={busy}>
      {c("save")}
    </button>
  );
}

/** Apps that sign in through the browser and were entered here by hand. */
function RegisteredApps({ signInOn }: { signInOn: boolean }) {
  const t = useT("apps");
  const [adding, setAdding] = useState(false);
  const query = useQuery({
    queryKey: APPS_KEY,
    queryFn: () => request<{ signInOn: boolean; apps: AppView[] }>("/api/apps/registered"),
    enabled: signInOn,
  });
  const remove = useSave(
    (app: AppView) => request(`/api/apps/registered/${encodeURIComponent(app.clientId)}`, { method: "DELETE" }),
    {
      done: t("wsAppRemoved"),
      refresh: [APPS_KEY, CONNECTIONS_KEY],
    },
  );
  return (
    <Card>
      <CardHeader
        actions={
          signInOn ? (
            <button type="button" className="shell-btn" onClick={() => setAdding(true)}>
              {t("wsRegister")}
            </button>
          ) : null
        }
      >
        {t("wsAppsTitle")}
      </CardHeader>
      <p className="dev-none">{t(signInOn ? "wsAppsBody" : "mcpKeysOnly")}</p>
      {signInOn ? (
        <QueryState query={query} what={t("wsAppsTitle")} lines={2}>
          {({ apps }) =>
            apps.length === 0 ? (
              <p className="dev-none">{t("wsAppsNone")}</p>
            ) : (
              <ul className="ui-rows">
                {apps.map((app) => (
                  <li key={app.clientId}>
                    <span style={{ flex: 1, minWidth: 200 }}>
                      <strong style={{ fontWeight: 600, overflowWrap: "anywhere" }}>{app.name}</strong>
                      <span className="muted" style={{ display: "block", fontSize: 13, overflowWrap: "anywhere" }}>
                        {t("wsClientId")}: <code className="dev-code">{app.clientId}</code>
                      </span>
                      <span className="muted" style={{ display: "block", fontSize: 13, overflowWrap: "anywhere" }}>
                        {`${[
                          t("wsAppReturns", { addresses: app.returnAddresses.join(", ") }),
                          t(`secret_${app.secret}`),
                          t("wsAppOpen", { count: app.connections }),
                        ].join(". ")}.`}
                      </span>
                    </span>
                    <button
                      type="button"
                      className="shell-btn"
                      data-size="sm"
                      disabled={remove.busy}
                      onClick={() =>
                        void askFirst(t("wsAppRemoveQuestion", { name: app.name }), t("wsAppRemove")).then(
                          (yes) => yes && remove.run(app),
                        )
                      }
                    >
                      {t("wsAppRemove")}
                      <span className="sr-only">: {app.name}</span>
                    </button>
                  </li>
                ))}
              </ul>
            )
          }
        </QueryState>
      ) : null}
      {adding ? <AppDialog onClose={() => setAdding(false)} /> : null}
    </Card>
  );
}

function AppDialog({ onClose }: { onClose: () => void }) {
  const t = useT("apps");
  const [name, setName] = useState("");
  const [addresses, setAddresses] = useState("");
  const [secret, setSecret] = useState<SecretWay>("none");
  const [made, setMade] = useState<{ clientId: string; clientSecret: string | null } | null>(null);
  const save = useSave(
    () =>
      request<{ clientId: string; clientSecret: string | null }>("/api/apps/registered", {
        body: {
          name,
          secret,
          returnAddresses: addresses
            .split("\n")
            .map((line) => line.trim())
            .filter(Boolean),
        },
      }),
    { refresh: [APPS_KEY], onDone: setMade, quiet: true },
  );
  if (made)
    return (
      <Modal title={t("wsAppOnceTitle")} onClose={onClose} maxWidth={520}>
        <Once
          intro={t(made.clientSecret ? "wsAppOnce" : "wsAppOnceNoSecret")}
          values={[
            { label: t("wsClientId"), value: made.clientId, copy: t("wsCopyId") },
            ...(made.clientSecret ? [{ label: t("wsClientSecret"), value: made.clientSecret, copy: t("wsCopySecret") }] : []),
          ]}
          onClose={onClose}
        />
      </Modal>
    );
  return (
    <Modal title={t("wsRegister")} onClose={onClose} maxWidth={500}>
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
          label={t("wsAppName")}
          hint={t("wsAppNameHint")}
          value={name}
          onChange={setName}
          required
          maxLength={60}
          error={save.fields.name}
        />
        <Field label={t("wsAppReturn")} hint={t("wsAppReturnHint")} error={save.fields.returnAddresses}>
          {(ids) => (
            <textarea
              {...ids}
              className="ui-input"
              required
              rows={3}
              spellCheck={false}
              value={addresses}
              onChange={(event) => setAddresses(event.target.value)}
            />
          )}
        </Field>
        <SelectField
          label={t("wsAppSecret")}
          value={secret}
          onChange={(value) => setSecret(value as SecretWay)}
          options={SECRET_WAYS.map((way) => ({ value: way, label: t(`secret_${way}`) }))}
          error={save.fields.secret}
        />
        <DialogActions onClose={onClose} label={t("wsRegister")} disabled={save.busy} />
      </form>
    </Modal>
  );
}
