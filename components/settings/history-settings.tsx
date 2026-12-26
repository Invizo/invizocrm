"use client";

import { useInfiniteQuery } from "@tanstack/react-query";
import { TableBox } from "@/components/invizo/ui/table-box";
import { useMemo, useState } from "react";
import { Changes } from "@/components/crm/records/changes";
import { useFormat } from "@/components/invizo/layout/workspace-context";
import { EmptyState } from "@/components/invizo/ui/empty-state";
import { FilterChip } from "@/components/invizo/ui/filter-chip";
import { LoadError } from "@/components/invizo/ui/load-error";
import { PageHeader } from "@/components/invizo/ui/page-header";
import { usePeople } from "@/components/settings/queries";
import { RECORD_TYPES } from "@/lib/access/permissions";
import type { HistoryRow } from "@/lib/history/read";
import { historySentence } from "@/lib/history/words";
import { request } from "@/lib/http/client";
import { useT } from "@/lib/i18n/client";

type Page = { entries: HistoryRow[]; more: boolean };

export function HistorySettings() {
  const t = useT("settings");
  const c = useT("common");
  const format = useFormat();
  const [type, setType] = useState<string | null>(null);
  const [person, setPerson] = useState<string | null>(null);
  const people = usePeople();
  const names = useMemo(() => new Map(people.data?.people.map((entry) => [entry.id, entry.name])), [people.data]);
  const history = useInfiniteQuery({
    queryKey: ["history", type, person],
    queryFn: ({ pageParam }) =>
      request<Page>(
        `/api/history?${new URLSearchParams({ ...(type && { type }), ...(person && { person }), ...(pageParam && { before: pageParam }) })}`,
      ),
    initialPageParam: "",
    getNextPageParam: (last) => (last.more ? last.entries.at(-1)?.id : undefined),
  });
  const entries = history.data?.pages.flatMap((page) => page.entries);
  return (
    <>
      <PageHeader title={t("historyTitle")} subtitle={t("historyBody")} />
      <div className="ui-actions">
        <FilterChip
          label={t("recordType")}
          value={type}
          onChange={setType}
          options={RECORD_TYPES.map((value) => ({ value, label: t(`record_${value}`) }))}
        />
        <FilterChip
          label={t("person")}
          value={person}
          onChange={setPerson}
          options={(people.data?.people ?? []).map((entry) => ({ value: entry.id, label: entry.name }))}
        />
      </div>
      {history.isError && !entries ? (
        <LoadError
          message={`${c("loadFailed", { what: t("historyTitle") })} ${c("loadFailedWhy")}`}
          onRetry={() => void history.refetch()}
        />
      ) : entries?.length === 0 ? (
        type || person ? (
          <EmptyState title={t("historyFiltered")} body={t("historyFilteredBody")} />
        ) : (
          <EmptyState title={t("historyEmpty")} body={t("historyEmptyBody")} />
        )
      ) : (
        <TableBox busy={history.isPending}>
          <table className="shell-table crm-table" data-tall>
            <thead>
              <tr>
                <th scope="col">{t("historyWhat")}</th>
                <th scope="col">{t("historyChanges")}</th>
                <th scope="col">{t("historyWho")}</th>
                <th scope="col">{t("historyWhen")}</th>
              </tr>
            </thead>
            <tbody>
              {entries?.map((entry) => (
                <tr key={entry.id}>
                  <td data-main>{historySentence(entry)}</td>
                  <td data-label={t("historyChanges")} data-wrap>
                    {Object.keys(entry.changes).length ? <Changes changes={entry.changes} names={names} /> : null}
                  </td>
                  <td data-label={t("historyWho")}>{entry.by}</td>
                  <td data-label={t("historyWhen")} className="num" style={{ whiteSpace: "nowrap" }}>
                    <time dateTime={entry.at}>{format.dateTime(entry.at)}</time>
                  </td>
                </tr>
              ))}
              {history.isPending ? (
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
      {history.hasNextPage ? (
        <div>
          <button
            type="button"
            className="shell-btn"
            disabled={history.isFetchingNextPage}
            onClick={() => void history.fetchNextPage()}
          >
            {t("historyMore")}
          </button>
        </div>
      ) : null}
    </>
  );
}
