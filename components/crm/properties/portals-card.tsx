"use client";

import { useQuery } from "@tanstack/react-query";
import { useFormat } from "@/components/invizo/layout/workspace-context";
import { Card } from "@/components/invizo/ui/card";
import { CardHeader } from "@/components/invizo/ui/card-header";
import { LoadError } from "@/components/invizo/ui/load-error";
import { RowMenu } from "@/components/invizo/ui/row-menu";
import { StatusPill } from "@/components/invizo/ui/status-pill";
import { request } from "@/lib/http/client";
import { useSave } from "@/lib/http/use-save";
import { useT } from "@/lib/i18n/client";
import type { OutField } from "@/lib/listings/outgoing-shape";
import type { Difference, HomeState, PortalOfHome } from "@/lib/portals/shape";

const TONES: Record<HomeState, "success" | "warning" | "danger" | "neutral"> = {
  ...{ live: "success", waiting: "neutral", incomplete: "warning", refused: "danger" },
  ...{ removing: "warning", off: "neutral", not_there: "neutral" },
} as const;

/** Where a missing detail is put right: a field of the form, or a part of the page or another page. */
const FIELD_OF: Partial<Record<OutField, string>> = {
  ...{ street: "hideAddress", latitude: "latitude", longitude: "longitude", price: "price", type: "type", area: "area" },
  ...{ city: "city", postalCode: "postalCode", bedrooms: "bedrooms", bathrooms: "bathrooms", interiorSize: "interiorSize" },
  ...{ lotSize: "lotSize", floor: "floor", yearBuilt: "yearBuilt", energyRating: "energyRating", features: "features" },
  description: "description",
};

export function usePortalWords() {
  const t = useT("portals");
  const format = useFormat();
  const field = (name: OutField) => {
    const key = `field_${name}` as "field_price";
    const word = t(key);
    return word === key ? t("field_other") : word;
  };
  return {
    field,
    fields: (names: OutField[]) => format.list([...new Set(names.map(field))]),
    difference: ({ kind, ours, theirs, at }: Difference) =>
      t(`difference_${kind}`, {
        ...{
          date: format.dateTime(at),
          ours: ours ? format.number(Number(ours)) : "",
          theirs: theirs ? format.number(Number(theirs)) : "",
        },
      }),
  };
}

export function PortalsCard({
  propertyId,
  hideAddress,
  mayEdit,
  updatedAt,
  onField,
}: {
  propertyId: string;
  hideAddress: boolean;
  mayEdit: boolean;
  updatedAt: string;
  onField: (field: string) => void;
}) {
  const t = useT("portals");
  const c = useT("common");
  const format = useFormat();
  const words = usePortalWords();
  const path = `/api/properties/${propertyId}/portals`;
  const query = useQuery({
    queryKey: ["property-portals", propertyId, updatedAt],
    queryFn: () => request<{ portals: PortalOfHome[] }>(path),
    placeholderData: (before) => before,
    // A change leaves within seconds, and the answer of the portal should show without a reload.
    refetchInterval: ({ state }) =>
      state.data?.portals.some((one) => ["waiting", "removing"].includes(one.state) && !one.held) ? 5_000 : false,
  });
  const set = useSave(
    ({ portalId, off }: { portalId: string; off: boolean }) => request(path, { method: "POST", body: { portalId, off } }),
    { done: (_, { off }) => t(off ? "keptOff" : "letOnDone"), refresh: [["property-portals", propertyId], ["timeline"]] },
  );
  if (query.isError)
    return (
      <Card>
        <CardHeader>{t("cardTitle")}</CardHeader>
        <LoadError message={c("loadFailed", { what: t("cardTitle") })} onRetry={() => void query.refetch()} />
      </Card>
    );
  // Most agencies have no portal connected, and then there is nothing to say.
  if (!query.data?.portals.length) return null;
  return (
    <Card>
      <CardHeader>{t("cardTitle")}</CardHeader>
      <ul className="ui-rows">
        {query.data.portals.map((one) => (
          <li key={one.id} className="feed-row">
            <div>
              <strong>{one.portal}</strong>
              {one.answeredAt ? <p className="muted">{t("answered", { date: format.dateTime(one.answeredAt) })}</p> : null}
              {one.state === "not_there" ? <p className="muted">{t("notPublished")}</p> : null}
              {one.missing.length ? (
                <>
                  <p>{t("missing")}</p>
                  <ul>
                    {[...new Map(one.missing.map((name) => [words.field(name), name])).values()].map((name) => {
                      const said =
                        hideAddress && ["street", "postalCode", "latitude"].includes(name)
                          ? t("hiddenAddress")
                          : words.field(name);
                      const at = FIELD_OF[name];
                      return (
                        <li key={name}>
                          {mayEdit && at ? (
                            <button type="button" className="link" onClick={() => onField(at)}>
                              {said}
                            </button>
                          ) : name === "photos" || name === "floorPlans" ? (
                            <a className="link" href="#photos">
                              {said}
                            </a>
                          ) : (
                            said
                          )}
                        </li>
                      );
                    })}
                  </ul>
                </>
              ) : null}
              {one.state === "refused" ? (
                <p>{one.message ? t("refusedWith", { message: one.message }) : t("refusedPlain")}</p>
              ) : null}
              {one.there && ["waiting", "incomplete", "refused"].includes(one.state) ? <p>{t("older")}</p> : null}
              {one.held && one.state !== "off" && one.state !== "not_there" ? <p>{t(`held_${one.held}`)}</p> : null}
              {one.difference ? <p>{words.difference(one.difference)}</p> : null}
              {one.url ? (
                <p>
                  <a className="link" href={one.url} target="_blank" rel="noreferrer">
                    {t("open")}
                  </a>
                </p>
              ) : null}
            </div>
            <StatusPill tone={TONES[one.state]}>{t(`state_${one.state}`)}</StatusPill>
            {mayEdit ? (
              <RowMenu
                label={one.portal}
                actions={[
                  {
                    label: t(one.off ? "letOn" : "keepOff", { name: one.portal }),
                    onSelect: () => void set.run({ portalId: one.id, off: !one.off }),
                  },
                ]}
              />
            ) : null}
          </li>
        ))}
      </ul>
    </Card>
  );
}
