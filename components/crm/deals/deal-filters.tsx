"use client";

import { useQuery } from "@tanstack/react-query";
import { usePipelines } from "@/components/crm/deals/shared";
import { useIsPhone } from "@/components/crm/calendar/shared";
import { useFormat } from "@/components/invizo/layout/workspace-context";
import { FilterChip } from "@/components/invizo/ui/filter-chip";
import type { StageSum } from "@/lib/deals/deals";
import { OUTCOMES } from "@/lib/deals/words";
import { request } from "@/lib/http/client";
import { useT } from "@/lib/i18n/client";

/** Which pipeline, and on the list which stage and outcome. */
export function DealFilters({
  board,
  read,
  change,
}: {
  board: boolean;
  read: (key: string) => string | null;
  change: (next: Record<string, string | null>) => void;
}) {
  const t = useT("deals");
  const all = usePipelines().data?.pipelines ?? [];
  const chosen = read("f.pipelineId");
  const pipeline = all.find((entry) => entry.id === chosen);
  const stuck = read("f.stuck") !== null;
  return (
    <>
      <select
        className="ui-input deal-pipeline"
        aria-label={t("pipeline")}
        value={chosen ?? (board ? (all[0]?.id ?? "") : "")}
        onChange={(event) => change({ "f.pipelineId": event.target.value || null, "f.stageId": null })}
      >
        {board ? null : <option value="">{t("allPipelines")}</option>}
        {all.map((entry) => (
          <option key={entry.id} value={entry.id}>
            {entry.archived ? t("archivedPipeline", { name: entry.name }) : entry.name}
          </option>
        ))}
      </select>
      <button
        type="button"
        className="shell-chip"
        data-active={stuck}
        aria-pressed={stuck}
        onClick={() => change({ "f.stuck": stuck ? null : "true" })}
      >
        {t("stuck")}
      </button>
      {!board && pipeline ? (
        <FilterChip
          label={t("stageName")}
          value={read("f.stageId")}
          onChange={(next) => change({ "f.stageId": next })}
          options={pipeline.stages.map((stage) => ({ value: stage.id, label: stage.name }))}
        />
      ) : null}
      {!board ? (
        <FilterChip
          label={t("outcome")}
          value={read("f.outcome")}
          onChange={(next) => change({ "f.outcome": next })}
          options={OUTCOMES.map((outcome) => ({ value: outcome, label: t(`stageKind_${outcome}`) }))}
        />
      ) : null}
    </>
  );
}

/** What the listed deals are worth by stage. Each currency has its own line, because sums across currencies mean nothing. */
export function Forecast({ query }: { query: string }) {
  const t = useT("deals");
  const format = useFormat();
  const phone = useIsPhone();
  const { data } = useQuery({
    queryKey: ["forecast", query],
    queryFn: () => request<{ stages: StageSum[] }>(`/api/deals/forecast?${query}`),
    placeholderData: (before) => before,
  });
  const lines = (data?.stages ?? []).flatMap((entry) =>
    (entry.sums.length ? entry.sums : [null]).map((sum) => ({ ...entry, sum })),
  );
  if (!lines.length) return null;
  const several = new Set(lines.map((line) => line.pipeline.id)).size > 1;
  const open = new Map<string, { total: number; weighted: number }>();
  for (const { stage, sum } of lines) {
    if (stage.outcome !== "OPEN" || !sum) continue;
    const before = open.get(sum.currency) ?? { total: 0, weighted: 0 };
    open.set(sum.currency, { total: before.total + Number(sum.total), weighted: before.weighted + Number(sum.weighted) });
  }
  const summary = [...open].map(([currency, { total, weighted }]) =>
    t("forecastOf", { total: format.money(total, currency), weighted: format.money(weighted, currency) }),
  );
  return (
    // Open where there is room for it; on a phone the deals come first.
    <details key={String(phone)} className="forecast" open={!phone}>
      <summary>
        <strong>{t("forecast")}</strong> {summary.length ? summary.join("; ") : t("forecastNone")}
      </summary>
      <table className="forecast-table">
        <thead>
          <tr>
            <th scope="col">{t("stageName")}</th>
            <th scope="col">{t("forecastDeals")}</th>
            <th scope="col">{t("forecastTotal")}</th>
            <th scope="col">{t("forecastWeighted")}</th>
          </tr>
        </thead>
        <tbody>
          {lines.map(({ stage, pipeline, count, sum, sums }) => (
            <tr key={`${stage.id}${sum?.currency}`}>
              {/* A stage with several currencies is one stage: its name and count stand beside all of them. */}
              {!sum || sum === sums[0] ? (
                <>
                  <th scope={sums.length > 1 ? "rowgroup" : "row"} rowSpan={sums.length || 1}>
                    {several ? `${pipeline.name}: ${stage.name}` : stage.name}
                    {stage.outcome === "OPEN" ? <span className="muted num"> {format.percent(stage.probability)}</span> : null}
                  </th>
                  <td className="num" rowSpan={sums.length || 1}>
                    {format.number(count)}
                  </td>
                </>
              ) : null}
              <td className="num">{sum ? format.money(sum.total, sum.currency) : null}</td>
              <td className="num">{sum ? format.money(sum.weighted, sum.currency) : null}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </details>
  );
}
