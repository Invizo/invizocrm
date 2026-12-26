"use client";

import { useInfiniteQuery } from "@tanstack/react-query";
import { TableBox } from "@/components/invizo/ui/table-box";
import { useState } from "react";
import { useFormat } from "@/components/invizo/layout/workspace-context";
import { Card } from "@/components/invizo/ui/card";
import { EmptyState } from "@/components/invizo/ui/empty-state";
import { FilterChip } from "@/components/invizo/ui/filter-chip";
import { LoadError } from "@/components/invizo/ui/load-error";
import { PageHeader } from "@/components/invizo/ui/page-header";
import { LinkTabs } from "@/components/invizo/ui/tabs";
import { usePeople } from "@/components/settings/queries";
import { SessionList } from "@/components/settings/session-list";
import { browserWords } from "@/lib/auth/browser-words";
import type { Outcome, SignInRow } from "@/lib/auth/log";
import { request } from "@/lib/http/client";
import { useT } from "@/lib/i18n/client";

type Place = "/settings/sessions" | "/settings/sessions/log";

function Head({ current }: { current: Place }) {
  const t = useT("settings");
  return (
    <>
      <PageHeader title={t("sessionsPage")} subtitle={t("sessionsBody")} />
      <LinkTabs
        label={t("sessionsPage")}
        current={current}
        tabs={[
          { href: "/settings/sessions", label: t("sessionsTitle") },
          { href: "/settings/sessions/log", label: t("logTitle") },
        ]}
      />
    </>
  );
}

export function SessionsSettings() {
  return (
    <>
      <Head current="/settings/sessions" />
      <Card>
        <SessionList everyone />
      </Card>
    </>
  );
}

export function SignInLogSettings() {
  const t = useT("settings");
  const c = useT("common");
  const format = useFormat();
  const [person, setPerson] = useState<string | null>(null);
  const [result, setResult] = useState<string | null>(null);
  const people = usePeople();
  const log = useInfiniteQuery({
    queryKey: ["sign-ins", person, result],
    queryFn: ({ pageParam }) =>
      request<{ entries: SignInRow[]; more: boolean }>(
        `/api/sign-ins?${new URLSearchParams({ ...(person && { person }), ...(result && { failed: "1" }), ...(pageParam && { before: pageParam }) })}`,
      ),
    initialPageParam: "",
    getNextPageParam: (last) => (last.more ? last.entries.at(-1)?.id : undefined),
  });
  const entries = log.data?.pages.flatMap((page) => page.entries);
  return (
    <>
      <Head current="/settings/sessions/log" />
      <div className="ui-actions">
        <FilterChip
          label={t("person")}
          value={person}
          onChange={setPerson}
          options={(people.data?.people ?? []).map((entry) => ({ value: entry.id, label: entry.name }))}
        />
        <FilterChip
          label={t("logResult")}
          value={result}
          onChange={setResult}
          options={[{ value: "failed", label: t("logFailed") }]}
        />
      </div>
      {log.isError && !entries ? (
        <LoadError
          message={`${c("loadFailed", { what: t("logTitle") })} ${c("loadFailedWhy")}`}
          onRetry={() => void log.refetch()}
        />
      ) : entries?.length === 0 ? (
        <EmptyState
          title={t(person || result ? "logFiltered" : "logEmpty")}
          body={t(person || result ? "logFilteredBody" : "logEmptyBody")}
        />
      ) : (
        <TableBox busy={log.isPending}>
          <table className="shell-table crm-table">
            <thead>
              <tr>
                <th scope="col">{t("person")}</th>
                <th scope="col">{t("logResult")}</th>
                <th scope="col">{t("logFrom")}</th>
                <th scope="col">{t("historyWhen")}</th>
              </tr>
            </thead>
            <tbody>
              {entries?.map((entry) => (
                <tr key={entry.id}>
                  <td data-main>{entry.person}</td>
                  <td data-label={t("logResult")}>
                    {t(`outcome_${entry.outcome as Outcome}`)}
                    <span className="muted" style={{ display: "block", fontSize: 13 }}>
                      {t(`method_${entry.method}`)}
                    </span>
                  </td>
                  <td data-label={t("logFrom")}>
                    {browserWords(entry.browser) ?? t("unknownBrowser")}
                    <span className="muted num" style={{ display: "block", fontSize: 13, overflowWrap: "anywhere" }}>
                      {entry.address}
                    </span>
                  </td>
                  <td data-label={t("historyWhen")} className="num" style={{ whiteSpace: "nowrap" }}>
                    <time dateTime={entry.at}>{format.dateTime(entry.at)}</time>
                  </td>
                </tr>
              ))}
              {log.isPending ? (
                <tr>
                  <td colSpan={4} role="status">
                    {c("loading")}
                  </td>
                </tr>
              ) : null}
            </tbody>
          </table>
        </TableBox>
      )}
      {log.hasNextPage ? (
        <div>
          <button type="button" className="shell-btn" disabled={log.isFetchingNextPage} onClick={() => void log.fetchNextPage()}>
            {t("logMore")}
          </button>
        </div>
      ) : null}
    </>
  );
}
