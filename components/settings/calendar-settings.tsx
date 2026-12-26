"use client";

import { useQuery } from "@tanstack/react-query";
import { CardHeader } from "@/components/invizo/ui/card-header";
import { Card } from "@/components/invizo/ui/card";
import { askFirst } from "@/components/invizo/ui/confirm";
import { EmptyState } from "@/components/invizo/ui/empty-state";
import { SelectField } from "@/components/invizo/ui/field";
import { useFormat } from "@/components/invizo/layout/workspace-context";
import { PageHeader } from "@/components/invizo/ui/page-header";
import { QueryState } from "@/components/invizo/ui/query-state";
import type { CalendarsView } from "@/lib/calendar/outside/accounts";
import { request } from "@/lib/http/client";
import { useSave } from "@/lib/http/use-save";
import { useT } from "@/lib/i18n/client";

const KEY = ["calendars"];
const RESULTS = ["connected", "declined", "expired", "rights", "failed"] as const;
type Account = CalendarsView["accounts"][number];

/** A person's own outside calendars: which ones block time, and which one receives their events. */
export function CalendarSettings({ result }: { result?: string }) {
  const t = useT("calendars");
  const query = useQuery({ queryKey: KEY, queryFn: () => request<CalendarsView>("/api/calendars") });
  const connect = useSave(
    async (provider: string) => {
      const { url } = await request<{ url: string }>("/api/calendars/connect", { body: { provider } });
      window.location.assign(url);
    },
    { refresh: [] },
  );
  const read = useSave(() => request("/api/calendars/sync", { method: "POST" }), { done: t("reading"), refresh: [KEY] });
  const how = RESULTS.find((entry) => entry === result);
  return (
    <>
      <PageHeader title={t("title")} subtitle={t("body")} />
      {how ? (
        <p className="ui-notice" role={how === "connected" ? "status" : "alert"}>
          {t(`result_${how}`)}
        </p>
      ) : null}
      <QueryState query={query} what={t("title")}>
        {({ providers, accounts }) => {
          const ready = providers.filter((provider) => provider.ready);
          const buttons = ready.map(({ id }, index) => (
            <button
              key={id}
              type="button"
              className="shell-btn"
              data-variant={index || accounts.length ? undefined : "primary"}
              disabled={connect.busy}
              onClick={() => void connect.run(id)}
            >
              {t("connect", { name: t(id) })}
            </button>
          ));
          if (!ready.length && !accounts.length)
            return (
              <Card>
                <EmptyState title={t("none")} body={t("notReady")} />
              </Card>
            );
          return (
            <>
              {accounts.length ? null : (
                <Card>
                  <EmptyState
                    title={t("none")}
                    body={`${t("noneBody")} ${t("how")}`}
                    action={<div className="ui-actions">{buttons}</div>}
                  />
                </Card>
              )}
              {accounts.length ? <Target accounts={accounts} /> : null}
              {accounts.map((account) => (
                <AccountCard
                  key={account.id}
                  account={account}
                  onAgain={() => void connect.run(account.provider)}
                  busy={connect.busy}
                />
              ))}
              {accounts.length ? (
                <div className="ui-actions">
                  {buttons}
                  <button type="button" className="shell-btn" disabled={read.busy} onClick={() => void read.run()}>
                    {t("readNow")}
                  </button>
                </div>
              ) : null}
            </>
          );
        }}
      </QueryState>
    </>
  );
}

function Target({ accounts }: { accounts: Account[] }) {
  const t = useT("calendars");
  const all = accounts.flatMap((account) => account.calendars.map((calendar) => ({ ...calendar, address: account.address })));
  const current = all.find((calendar) => calendar.target)?.id ?? "";
  const save = useSave(
    (id: string) => request(`/api/calendars/${id || current}`, { method: "PATCH", body: { target: Boolean(id) } }),
    { done: t("saved"), refresh: [KEY] },
  );
  return (
    <Card>
      <div style={{ maxWidth: 420 }}>
        <SelectField
          label={t("target")}
          hint={t("targetHint")}
          value={current}
          onChange={(id) => {
            if (id !== current) void save.run(id);
          }}
          options={[
            { value: "", label: t("nowhere") },
            ...all
              .filter((calendar) => calendar.writable)
              .map((calendar) => ({
                value: calendar.id,
                label: accounts.length > 1 ? `${calendar.name} (${calendar.address})` : calendar.name,
              })),
          ]}
        />
      </div>
    </Card>
  );
}

function AccountCard({ account, onAgain, busy }: { account: Account; onAgain: () => void; busy: boolean }) {
  const t = useT("calendars");
  const format = useFormat();
  const name = `${t(account.provider)}, ${account.address}`;
  const change = useSave(
    ({ id, blocks }: { id: string; blocks: boolean }) => request(`/api/calendars/${id}`, { method: "PATCH", body: { blocks } }),
    { done: t("saved"), refresh: [KEY] },
  );
  const leave = useSave(() => request(`/api/calendars/accounts/${account.id}`, { method: "DELETE" }), {
    ...{ done: t("disconnected"), refresh: [KEY] },
  });
  return (
    <Card>
      <CardHeader
        actions={
          <button
            type="button"
            className="shell-btn"
            data-size="sm"
            disabled={leave.busy}
            onClick={async () => {
              if (await askFirst(t("disconnectQuestion", { name }), t("disconnect"))) void leave.run();
            }}
          >
            {t("disconnect")}
          </button>
        }
      >
        <h2 className="crm-heading">{name}</h2>
      </CardHeader>
      {account.broken ? (
        <div className="ui-notice" role="alert">
          <p>{t("broken")}</p>
          <div className="ui-actions">
            <button type="button" className="shell-btn" data-variant="primary" disabled={busy} onClick={onAgain}>
              {t("again")}
            </button>
          </div>
        </div>
      ) : null}
      <fieldset className="ui-form" style={{ border: 0, padding: 0, margin: 0 }}>
        <legend className="crm-heading">{t("blocks")}</legend>
        {account.calendars.map((calendar) => (
          <div key={calendar.id}>
            <label className="ui-check">
              <input
                type="checkbox"
                checked={calendar.blocks}
                disabled={change.busy}
                onChange={(event) => void change.run({ id: calendar.id, blocks: event.target.checked })}
              />
              {calendar.name}
            </label>
            {calendar.blocks || calendar.target ? (
              <p className="ui-hint">
                {calendar.failing && !account.broken
                  ? t("failing")
                  : calendar.checkedAt
                    ? t("checked", { when: format.dateTime(calendar.checkedAt) })
                    : t("waiting")}
              </p>
            ) : null}
          </div>
        ))}
      </fieldset>
    </Card>
  );
}
