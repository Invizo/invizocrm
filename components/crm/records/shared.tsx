"use client";

import { useQuery } from "@tanstack/react-query";
import { StageTime } from "@/components/crm/deals/shared";
import { StatusPill, type StatusTone } from "@/components/invizo/ui/status-pill";
import { useFormat, useWorkspace } from "@/components/invizo/layout/workspace-context";
import { request } from "@/lib/http/client";
import { useLocale, useT } from "@/lib/i18n/client";
import { formatDate } from "@/lib/i18n/format";
import type { Colleague, TeamChoice } from "@/lib/records/colleagues";
import type { FieldDef } from "@/lib/records/definitions";
import type { RecordView } from "@/lib/records/engine";

/** Fields this person may see and change, decided on the server. */
export type FieldAccess = { readable: string[]; writable: string[] };

export const useColleagues = () =>
  useQuery({
    queryKey: ["colleagues"],
    queryFn: () => request<{ people: Colleague[]; teams: TeamChoice[] }>("/api/colleagues"),
  });

/** "Interior size (sq ft)": sizes and prices say in what they are counted. */
export function useFieldLabel() {
  const t = useT("records");
  const { areaUnit } = useWorkspace();
  return (field: FieldDef): string => {
    const label = t(field.label as "name");
    return field.size ? t("withUnit", { label, unit: areaUnit === "sqft" ? "sq ft" : "m²" }) : label;
  };
}

const TONES: Record<string, StatusTone> = {
  NEW: "info",
  CONTACTED: "warning",
  QUALIFIED: "success",
  CONVERTED: "success",
  LOST: "neutral",
  SPAM: "danger",
  DRAFT: "neutral",
  ACTIVE: "success",
  UNDER_OFFER: "warning",
  SOLD: "info",
  RENTED: "info",
  WITHDRAWN: "neutral",
  ARCHIVED: "neutral",
  OPEN: "success",
  PAUSED: "warning",
  CLOSED: "neutral",
};

export const statusTone = (status: unknown): StatusTone => TONES[String(status)] ?? "neutral";

/** A stored value the way people read it. */
export function useValue() {
  const t = useT("records");
  const format = useFormat();
  const locale = useLocale();
  const word = (field: FieldDef, value: string) => t(`${field.name}_${value}` as Parameters<typeof t>[0]);
  return function written(
    field: FieldDef,
    value: unknown,
    record?: Pick<RecordView, "currency" | "links" | "stage">,
  ): React.ReactNode {
    if (field.kind === "link" || field.kind === "links")
      return record?.links?.[field.name]?.map((entry) => entry.name).join(", ") || null;
    if (field.kind === "stage")
      return record?.stage ? (
        <span className="stage-cell">
          {record.stage.name}
          {record.stage.outcome === "OPEN" ? <StageTime stage={record.stage} /> : null}
        </span>
      ) : null;
    if (field.kind === "flag") return value === null || value === undefined ? null : t(value ? "yes" : "no");
    if (value === null || value === undefined || value === "" || (Array.isArray(value) && !value.length)) return null;
    if (Array.isArray(value)) return value.map((entry) => (field.options ? word(field, String(entry)) : entry)).join(", ");
    if (field.kind === "money") return <span className="num">{format.money(String(value), record?.currency)}</span>;
    if (field.size) return <span className="num">{format.area(Number(value))}</span>;
    if (field.kind === "number")
      return <span className="num">{field.name === "yearBuilt" ? String(value) : format.number(Number(value))}</span>;
    // A day has no time zone: the 4th stays the 4th everywhere.
    if (field.kind === "day") return formatDate(locale, String(value), { dateStyle: "medium", timeZone: "UTC" });
    if (field.kind === "date") return format.date(String(value));
    if (field.name === "status") return <StatusPill tone={statusTone(value)}>{word(field, String(value))}</StatusPill>;
    if (field.options) return word(field, String(value));
    if (field.name === "source" && value === "manual") return t("sourceManual");
    return String(value);
  };
}
