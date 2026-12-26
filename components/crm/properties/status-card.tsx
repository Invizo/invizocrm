"use client";

import { useQuery } from "@tanstack/react-query";
import { useState } from "react";
import { statusTone } from "@/components/crm/records/shared";
import { useFormat } from "@/components/invizo/layout/workspace-context";
import { Card } from "@/components/invizo/ui/card";
import { CardHeader } from "@/components/invizo/ui/card-header";
import { LoadError } from "@/components/invizo/ui/load-error";
import { RowMenu } from "@/components/invizo/ui/row-menu";
import { StatusPill } from "@/components/invizo/ui/status-pill";
import { request } from "@/lib/http/client";
import { useSave } from "@/lib/http/use-save";
import { useT } from "@/lib/i18n/client";
import type { PropertyLog } from "@/lib/properties/log";
import { DEFINITIONS } from "@/lib/records/definitions";

const STATUSES = DEFINITIONS.properties.fields.find((field) => field.name === "status")!.options!;
const LIVE = ["ACTIVE", "UNDER_OFFER"];
const FEW = 5;

/** Whether visitors see the property, what is missing for that, and how status and price changed. */
export function StatusCard({
  propertyId,
  currency,
  mayChange,
  updatedAt,
}: {
  propertyId: string;
  currency: string;
  mayChange: boolean;
  updatedAt: string;
}) {
  const t = useT("properties");
  const r = useT("records");
  const c = useT("common");
  const format = useFormat();
  const [all, setAll] = useState(false);
  const log = useQuery({
    queryKey: ["property-log", propertyId, updatedAt],
    queryFn: () => request<PropertyLog>(`/api/properties/${propertyId}/log`),
    placeholderData: (before) => before,
  });
  const save = useSave(
    (status: string) => request(`/api/records/properties/${propertyId}`, { method: "PATCH", body: { status } }),
    {
      quiet: true,
      done: t("statusSaved"),
      refresh: [
        ["record", "properties", propertyId],
        ["records", "properties"],
        ["property-log", propertyId],
        ["matches"],
        ["timeline"],
      ],
    },
  );
  const word = (status: string) => r(`status_${status}` as "status_ACTIVE");
  const written = (kind: "status" | "price", value: string | null) =>
    kind === "status" ? (value ? word(value) : null) : value ? format.money(value, currency) : t("historyNone");
  const data = log.data;
  if (!data)
    return (
      <Card>
        <CardHeader>{t("statusTitle")}</CardHeader>
        {log.isError ? (
          <LoadError message={c("loadFailed", { what: t("statusTitle") })} onRetry={() => void log.refetch()} />
        ) : (
          <p role="status" className="crm-pad">
            {c("loading")}
          </p>
        )}
      </Card>
    );
  const live = LIVE.includes(data.status);
  // The first step is a button of its own; everything else is in the menu.
  const first = live ? null : "ACTIVE";
  const refused = (save.error?.details as { missing?: PropertyLog["missing"] } | undefined)?.missing;
  const missing = (items: PropertyLog["missing"]) => (
    <ul>
      {items.map((item) => (
        <li key={item}>{t(`missing_${item}`)}</li>
      ))}
    </ul>
  );
  return (
    <Card>
      <CardHeader
        actions={
          <>
            {data.page ? (
              <a className="shell-btn" data-size="sm" href={data.page} target="_blank" rel="noreferrer">
                {t("openPage")}
              </a>
            ) : null}
            {mayChange && first ? (
              <button
                type="button"
                className="shell-btn"
                data-size="sm"
                data-variant="primary"
                disabled={save.busy}
                onClick={() => void save.run(first)}
              >
                {t(data.status === "DRAFT" ? "publish" : "publishAgain")}
              </button>
            ) : null}
            {mayChange ? (
              <RowMenu
                label={t("statusOther")}
                actions={STATUSES.filter((status) => status !== data.status && status !== first).map((status) => ({
                  label: t("setStatus", { status: word(status) }),
                  onSelect: () => void save.run(status),
                }))}
              />
            ) : null}
          </>
        }
      >
        {t("statusTitle")}
      </CardHeader>
      <div className="crm-pad status-now">
        <p>
          <StatusPill tone={statusTone(data.status)}>{word(data.status)}</StatusPill>{" "}
          {t(live ? "shownToVisitors" : data.page ? "endedForVisitors" : "hiddenFromVisitors")}
        </p>
        {save.error ? (
          <div role="alert" className="crm-notice">
            {refused?.length ? (
              <>
                <strong>{t("notPublished")}</strong>
                {missing(refused)}
              </>
            ) : (
              save.error.message
            )}
          </div>
        ) : !live && data.missing.length ? (
          <div>
            <strong>{t("stillNeeded")}</strong>
            {missing(data.missing)}
          </div>
        ) : null}
      </div>
      {data.changes.length ? (
        <>
          <h3 className="crm-heading crm-pad status-history">{t("historyTitle")}</h3>
          <ul className="ui-rows">
            {data.changes.slice(0, all ? undefined : FEW).map((change) => {
              const before = written(change.kind, change.from);
              return (
                <li key={change.id} className="status-change">
                  <span className="num">
                    {change.from === null || !before
                      ? written(change.kind, change.to)
                      : t("historyStep", { before, after: written(change.kind, change.to)! })}
                  </span>
                  <span className="muted">
                    {change.by}, <time dateTime={change.at}>{format.date(change.at)}</time>
                  </span>
                </li>
              );
            })}
          </ul>
          {!all && data.changes.length > FEW ? (
            <div className="crm-pad">
              <button type="button" className="shell-btn" data-size="sm" onClick={() => setAll(true)}>
                {t("historyAll", { count: data.changes.length })}
              </button>
            </div>
          ) : null}
        </>
      ) : null}
    </Card>
  );
}
