"use client";

import { useQuery } from "@tanstack/react-query";
import { TableBox } from "@/components/invizo/ui/table-box";
import { useFormat } from "@/components/invizo/layout/workspace-context";
import { EmptyState } from "@/components/invizo/ui/empty-state";
import { PageHeader } from "@/components/invizo/ui/page-header";
import { QueryState } from "@/components/invizo/ui/query-state";
import { fieldWords } from "@/lib/history/words";
import { request } from "@/lib/http/client";
import { useSave } from "@/lib/http/use-save";
import { useT } from "@/lib/i18n/client";

type Group = { name: string; error: string; count: number; lastAt: string };
const JOBS_KEY = ["failed-jobs"];

export function JobsSettings() {
  const t = useT("settings");
  const format = useFormat();
  const query = useQuery({
    queryKey: JOBS_KEY,
    queryFn: () => request<{ groups: Group[] }>("/api/jobs"),
    refetchInterval: 30_000,
  });
  const act = useSave(
    ({ group: { name, error }, action }: { group: Group; action: "retry" | "dismiss" }) =>
      request<{ count: number }>("/api/jobs", { body: { name, error, action } }),
    { done: ({ count }, { action }) => t(action === "retry" ? "jobQueued" : "jobDismissed", { count }), refresh: [JOBS_KEY] },
  );
  return (
    <>
      <PageHeader title={t("jobsTitle")} subtitle={t("jobsBody")} />
      <QueryState query={query} what={t("jobsTitle")}>
        {({ groups }) =>
          groups.length === 0 ? (
            <EmptyState title={t("jobsEmpty")} body={t("jobsEmptyBody")} />
          ) : (
            <TableBox>
              <table className="shell-table crm-table">
                <thead>
                  <tr>
                    <th scope="col">{t("job")}</th>
                    <th scope="col">{t("jobError")}</th>
                    <th scope="col">{t("jobCount")}</th>
                    <th scope="col">{t("jobLast")}</th>
                    <th scope="col">
                      <span className="sr-only">{t("jobRetry")}</span>
                    </th>
                  </tr>
                </thead>
                <tbody>
                  {groups.map((job) => (
                    <tr key={`${job.name}:${job.error}`}>
                      <td data-main>{fieldWords(job.name.replace(/[-:.]/g, " "))}</td>
                      <td data-label={t("jobError")} style={{ overflowWrap: "anywhere" }}>
                        {job.error}
                      </td>
                      <td data-label={t("jobCount")} className="num">
                        {format.number(job.count)}
                      </td>
                      <td data-label={t("jobLast")} className="num">
                        <time dateTime={job.lastAt}>{format.dateTime(job.lastAt)}</time>
                      </td>
                      <td data-actions>
                        <span className="ui-actions" data-align="end" style={{ flexWrap: "nowrap" }}>
                          <button
                            type="button"
                            className="shell-btn"
                            data-size="sm"
                            disabled={act.busy}
                            onClick={() => void act.run({ group: job, action: "retry" })}
                          >
                            {t(job.count > 1 ? "jobRetryAll" : "jobRetry")}
                          </button>
                          <button
                            type="button"
                            className="shell-btn"
                            data-size="sm"
                            data-variant="ghost"
                            disabled={act.busy}
                            onClick={() => void act.run({ group: job, action: "dismiss" })}
                          >
                            {t(job.count > 1 ? "jobDismissAll" : "jobDismiss")}
                          </button>
                        </span>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </TableBox>
          )
        }
      </QueryState>
    </>
  );
}
