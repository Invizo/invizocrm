"use client";

import { useQuery } from "@tanstack/react-query";
import { useFormat } from "@/components/invizo/layout/workspace-context";
import { Card } from "@/components/invizo/ui/card";
import { CardHeader } from "@/components/invizo/ui/card-header";
import { askFirst } from "@/components/invizo/ui/confirm";
import { EmptyState } from "@/components/invizo/ui/empty-state";
import { PageHeader } from "@/components/invizo/ui/page-header";
import { QueryState } from "@/components/invizo/ui/query-state";
import { TableBox } from "@/components/invizo/ui/table-box";
import { request } from "@/lib/http/client";
import { useSave } from "@/lib/http/use-save";
import { useT } from "@/lib/i18n/client";
import { SendingPaused } from "@/components/settings/health-settings";
import type { OutboxGroup } from "@/lib/outbox/admin";

const KEY = ["outbox"];
type Choice = { id: string } | Pick<OutboxGroup, "channel" | "status" | "error">;

/** What waits or stopped, grouped by reason, so one cause is dealt with once. */
export function OutboxSettings() {
  const t = useT("sending");
  const query = useQuery({
    queryKey: KEY,
    queryFn: () => request<{ groups: OutboxGroup[]; paused: { since: string | null; mayResume: boolean } }>("/api/outbox"),
    refetchInterval: 30_000,
  });
  return (
    <>
      <PageHeader title={t("outboxTitle")} subtitle={t("outboxBody")} />
      <QueryState query={query} what={t("outboxTitle")}>
        {({ groups, paused }) => (
          <>
            <SendingPaused {...paused} />
            {groups.length ? (
              groups.map((group) => <Group key={`${group.status}:${group.channel}:${group.error}`} group={group} />)
            ) : (
              <EmptyState title={t("outboxEmpty")} body={t("outboxEmptyBody")} />
            )}
          </>
        )}
      </QueryState>
    </>
  );
}

function Group({ group }: { group: OutboxGroup }) {
  const t = useT("sending");
  const format = useFormat();
  const act = useSave(
    (input: { choice: Choice; action: "retry" | "drop" }) => request<{ count: number }>("/api/outbox", { body: input }),
    { done: ({ count }, { action }) => t(action === "retry" ? "retried" : "dropped", { count }), refresh: [KEY] },
  );
  const { status, channel, error, count, rows } = group;
  const stopped = status === "HELD" || status === "FAILED" || status === "UNKNOWN";
  const all: Choice = { status, channel, error };
  const retry = async (choice: Choice) => {
    if (status !== "UNKNOWN" || (await askFirst(t("retryUnknownQuestion"), t("retry"))))
      void act.run({ choice, action: "retry" });
  };
  const drop = async (choice: Choice, many: number) => {
    if (await askFirst(t("dropQuestion", { count: many }), t("drop"))) void act.run({ choice, action: "drop" });
  };
  return (
    <Card>
      <CardHeader
        actions={
          stopped ? (
            <span className="ui-actions">
              <button type="button" className="shell-btn" data-size="sm" disabled={act.busy} onClick={() => void retry(all)}>
                {t("retryAll")}
              </button>
              <button
                type="button"
                className="shell-btn"
                data-size="sm"
                data-variant="ghost"
                disabled={act.busy}
                onClick={() => void drop(all, count)}
              >
                {t("dropAll")}
              </button>
            </span>
          ) : null
        }
      >
        {t(`channel_${channel}`)}: {t(`status_${status}` as "status_HELD")}
      </CardHeader>
      <div className="ui-card-body">
        <p>
          <strong>{t("groupCount", { count })}.</strong> {error}
        </p>
        <p className="ui-hint">{t(`help_${status}` as "help_HELD")}</p>
      </div>
      <TableBox>
        <table className="shell-table crm-table">
          <thead>
            <tr>
              <th scope="col">{t("to")}</th>
              <th scope="col">{t("subject")}</th>
              <th scope="col">{t(status === "QUEUED" ? "goesOut" : "written")}</th>
              <th scope="col">
                <span className="sr-only">{t("drop")}</span>
              </th>
            </tr>
          </thead>
          <tbody>
            {rows.map((row) => (
              <tr key={row.id}>
                <td data-main style={{ overflowWrap: "anywhere" }}>
                  {row.to}
                </td>
                <td data-label={t("subject")}>{row.subject ?? <span className="muted">{t("noSubject")}</span>}</td>
                <td data-label={t(status === "QUEUED" ? "goesOut" : "written")} className="num">
                  {format.dateTime(status === "QUEUED" ? row.sendAfter : row.createdAt)}
                </td>
                <td data-actions>
                  {status === "SENDING" ? null : (
                    <span className="ui-actions" data-align="end" style={{ flexWrap: "nowrap" }}>
                      {stopped ? (
                        <button
                          type="button"
                          className="shell-btn"
                          data-size="sm"
                          aria-label={`${t("retry")}: ${row.to}`}
                          disabled={act.busy}
                          onClick={() => void retry({ id: row.id })}
                        >
                          {t("retry")}
                        </button>
                      ) : null}
                      <button
                        type="button"
                        className="shell-btn"
                        data-size="sm"
                        data-variant="ghost"
                        aria-label={`${t("drop")}: ${row.to}`}
                        disabled={act.busy}
                        onClick={() => void drop({ id: row.id }, 1)}
                      >
                        {t("drop")}
                      </button>
                    </span>
                  )}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </TableBox>
      {count > rows.length ? <p className="ui-card-body ui-hint">{t("groupMore", { count: count - rows.length })}</p> : null}
    </Card>
  );
}
