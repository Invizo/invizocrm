"use client";

import Link from "next/link";
import { useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { useFormat } from "@/components/invizo/layout/workspace-context";
import { askFirst } from "@/components/invizo/ui/confirm";
import { Modal } from "@/components/invizo/ui/modal";
import { QueryState } from "@/components/invizo/ui/query-state";
import { LinkTabs } from "@/components/invizo/ui/tabs";
import type { CallView, ConnectionView } from "@/lib/apps/connections";
import { request } from "@/lib/http/client";
import { useSave } from "@/lib/http/use-save";
import { useT } from "@/lib/i18n/client";

/** Every list of connections is read again after one of them changed. */
export const CONNECTIONS_KEY = ["app-connections"];

export function McpTabs({ current }: { current: "/developers/mcp" | "/developers/mcp/workspace" }) {
  const t = useT("apps");
  return (
    <LinkTabs
      label={t("mcpTitle")}
      current={current}
      tabs={[
        { href: "/developers/mcp", label: t("tabMine") },
        { href: "/developers/mcp/workspace", label: t("tabWorkspace") },
      ]}
    />
  );
}

/** Connections with what each may do, when it ends and when it was last used. Ended ones fold away below. */
export function ConnectionRows({ rows, everyone }: { rows: ConnectionView[]; everyone?: boolean }) {
  const t = useT("apps");
  const format = useFormat();
  const [calls, setCalls] = useState<ConnectionView | null>(null);
  const end = useSave((row: ConnectionView) => request(`/api/apps/connections/${row.id}`, { method: "DELETE" }), {
    done: t("mcpEnded"),
    refresh: [CONNECTIONS_KEY],
  });
  const open = rows.filter((row) => row.state === "open");
  const older = rows.filter((row) => row.state !== "open");
  const line = (row: ConnectionView) => {
    const until =
      row.state === "ended"
        ? t("mcpState_ended", { date: format.date(row.endedAt ?? row.createdAt) })
        : row.state === "expired"
          ? t("mcpState_expired", { date: format.date(row.expiresAt ?? row.createdAt) })
          : row.expiresAt
            ? t("mcpEnds", { date: format.date(row.expiresAt) })
            : t("mcpNoEnd");
    const kind = row.kind === "key" ? t("mcpKind_key", { end: row.keyEnd ?? "" }) : t("mcpKind_app");
    return `${[kind, t(row.mayChange ? "mcpReadsAdds" : "mcpReads"), until].join(". ")}.`;
  };
  const list = (shown: ConnectionView[]) => (
    <ul className="ui-rows">
      {shown.map((row) => {
        const named = everyone ? `${row.name}, ${row.person.name}` : row.name;
        return (
          <li key={row.id}>
            <span style={{ flex: 1, minWidth: 200 }}>
              <strong style={{ fontWeight: 600, overflowWrap: "anywhere" }}>{row.name}</strong>
              {everyone ? <span className="muted">, {row.person.name}</span> : null}
              <span className="muted" style={{ display: "block", fontSize: 13 }}>
                {line(row)}
              </span>
              <span className="muted" style={{ display: "block", fontSize: 13 }}>
                {row.lastUsedAt ? t("mcpLastUsed", { ago: format.ago(row.lastUsedAt) }) : t("mcpNeverUsed")}
              </span>
            </span>
            <span className="ui-actions">
              <button type="button" className="shell-btn" data-size="sm" onClick={() => setCalls(row)}>
                {t("mcpCalls")}
                <span className="sr-only">: {named}</span>
              </button>
              {row.state === "open" ? (
                <button
                  type="button"
                  className="shell-btn"
                  data-size="sm"
                  disabled={end.busy}
                  onClick={() =>
                    void askFirst(t("mcpEndQuestion", { name: row.name }), t("mcpEnd")).then((yes) => yes && end.run(row))
                  }
                >
                  {t("mcpEnd")}
                  <span className="sr-only">: {named}</span>
                </button>
              ) : null}
            </span>
          </li>
        );
      })}
    </ul>
  );
  return (
    <>
      {open.length ? list(open) : null}
      {older.length ? (
        <details className="dev-older">
          <summary>{t("mcpOlder", { count: older.length })}</summary>
          {list(older)}
        </details>
      ) : null}
      {calls ? <CallsDialog connection={calls} onClose={() => setCalls(null)} /> : null}
    </>
  );
}

/** What a connection called lately, so its person and admins can see what an app did. */
function CallsDialog({ connection, onClose }: { connection: ConnectionView; onClose: () => void }) {
  const t = useT("apps");
  const format = useFormat();
  const query = useQuery({
    queryKey: ["app-calls", connection.id],
    queryFn: () => request<CallView[]>(`/api/apps/connections/${connection.id}/calls`),
  });
  return (
    <Modal title={t("mcpCallsTitle", { name: connection.name })} onClose={onClose}>
      <p className="ui-hint">{t("mcpCallsBody")}</p>
      <QueryState query={query} what={t("mcpCalls")} lines={4}>
        {(calls) =>
          calls.length === 0 ? (
            <p>{t("mcpCallsNone")}</p>
          ) : (
            <ul className="ui-rows dev-calls">
              {calls.map((call) => (
                <li key={call.id}>
                  <span style={{ flex: 1, minWidth: 0 }}>
                    <code className="dev-code">{call.name}</code>
                    <span className="muted" style={{ display: "block", fontSize: 13 }}>
                      {t(`outcome_${call.outcome}`)}, <time dateTime={call.at}>{format.dateTime(call.at)}</time>
                    </span>
                  </span>
                  {call.link ? (
                    <Link className="link" href={call.link}>
                      {t("callOpen")}
                    </Link>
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
