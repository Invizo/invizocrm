"use client";

import { useQuery } from "@tanstack/react-query";
import { useRouter } from "next/navigation";
import { useFormat } from "@/components/invizo/layout/workspace-context";
import { Card } from "@/components/invizo/ui/card";
import { CardHeader } from "@/components/invizo/ui/card-header";
import { request } from "@/lib/http/client";
import { useSave } from "@/lib/http/use-save";
import { useT } from "@/lib/i18n/client";
import type { FieldOrigin } from "@/lib/listings/own";
import { DEFINITIONS } from "@/lib/records/definitions";

/** Which listing feed fills this property, and what was changed here instead. Nothing for a property without a feed. */
export function OriginCard({ propertyId, mayEdit, updatedAt }: { propertyId: string; mayEdit: boolean; updatedAt: string }) {
  const t = useT("listings");
  const r = useT("records");
  const format = useFormat();
  const router = useRouter();
  const path = `/api/properties/${propertyId}/origin`;
  const query = useQuery({
    queryKey: ["property-origin", propertyId, updatedAt],
    queryFn: () => request<{ origin: FieldOrigin | null }>(path),
    placeholderData: (before) => before,
  });
  const back = useSave((field: string) => request(path, { method: "POST", body: { field } }), {
    done: t("originBackDone"),
    refresh: [["property-origin", propertyId], ["record"], ["records"], ["property-log", propertyId], ["photos", propertyId]],
    onDone: () => router.refresh(),
  });
  const origin = query.data?.origin;
  if (!origin) return null;
  const labelOf = (name: string) => {
    const field = DEFINITIONS.properties.fields.find((entry) => entry.name === name);
    return field ? r(field.label as "name") : t("photos");
  };
  const said = (name: string, value: string | null) => {
    if (!value) return t("originNoValue");
    const field = DEFINITIONS.properties.fields.find((entry) => entry.name === name);
    return field?.options?.includes(value) ? r(`${name}_${value}` as "status_NEW") : value;
  };
  return (
    <Card>
      <CardHeader>{t("origin")}</CardHeader>
      <div className="ui-card-body ui-form">
        <p>
          {t(origin.gone ? "originGone" : "originBody", {
            source: origin.source.name,
            id: origin.externalId,
            date: format.dateTime(origin.seenAt),
          })}
        </p>
        {origin.own.length ? (
          <div>
            <h3>{t("originOwn")}</h3>
            <p className="muted">{t("originOwnBody")}</p>
          </div>
        ) : null}
      </div>
      {origin.own.length ? (
        <ul className="ui-rows">
          {origin.own.map(({ field, theirs }) => (
            <li key={field} className="feed-row">
              <div>
                <strong>{labelOf(field)}</strong>
                {field === "photos" ? null : <p className="muted">{t("originTheirs", { value: said(field, theirs) })}</p>}
              </div>
              {mayEdit ? (
                <button
                  type="button"
                  className="shell-btn"
                  data-size="sm"
                  disabled={back.busy}
                  aria-label={`${labelOf(field)}: ${t(field === "photos" ? "originBackPhotos" : "originBack")}`}
                  onClick={() => void back.run(field)}
                >
                  {t(field === "photos" ? "originBackPhotos" : "originBack")}
                </button>
              ) : null}
            </li>
          ))}
        </ul>
      ) : null}
    </Card>
  );
}
