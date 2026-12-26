"use client";

import { useQuery } from "@tanstack/react-query";
import { StatusPill, type StatusTone } from "@/components/invizo/ui/status-pill";
import type { DealDetail } from "@/lib/deals/deals";
import type { PipelineRow } from "@/lib/deals/pipelines";
import { request } from "@/lib/http/client";
import { useLocale, useT } from "@/lib/i18n/client";
import { formatDate } from "@/lib/i18n/format";
import type { RecordView } from "@/lib/records/engine";

/** What a change to a deal can show up in. */
export const DEAL_KEYS = [["board"], ["forecast"], ["records", "deals"], ["record", "deals"], ["deal"], ["today"], ["timeline"]];
export const PROPERTY_KEYS = [["records", "properties"], ["record", "properties"], ["property-log"], ["matches"]];

export const usePipelines = (wanted = true) =>
  useQuery({
    enabled: wanted,
    queryKey: ["pipelines"],
    queryFn: () => request<{ pipelines: PipelineRow[]; lostReasons: string[] }>("/api/pipelines"),
  });

export const useDealDetail = (id: string) =>
  useQuery({ queryKey: ["deal", id, "detail"], queryFn: () => request<DealDetail>(`/api/deals/${id}`) });

/** What a deal is worth: the final price once it is won, and until then its value. */
export const amountOf = (deal: Pick<RecordView, "values">) => deal.values.finalPrice ?? deal.values.value;

/** How long a deal has been where it is, and in words when that is longer than its stage allows. */
export function StageTime({ stage }: { stage: NonNullable<RecordView["stage"]> }) {
  const t = useT("deals");
  return (
    <span className="stage-time">
      {stage.days ? t("daysInStage", { count: stage.days }) : t("sinceToday")}
      {stage.stuck ? <StatusPill tone="warning">{t("stuck")}</StatusPill> : null}
    </span>
  );
}

/** A day without a time is the same day everywhere, whatever the time zone. */
export function useDay() {
  const locale = useLocale();
  return (day: string) => formatDate(locale, day.slice(0, 10), { dateStyle: "medium", timeZone: "UTC" });
}

const TONES: Record<string, StatusTone> = {
  SUBMITTED: "info",
  ACCEPTED: "success",
  EXPIRED: "warning",
  REJECTED: "danger",
};
export const offerTone = (status: string): StatusTone => TONES[status] ?? "neutral";
