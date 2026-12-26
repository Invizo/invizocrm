"use client";

import { keepPreviousData, useQuery } from "@tanstack/react-query";
import Link from "next/link";
import { useMemo, useState } from "react";
import { AddressPlate } from "@/components/crm/address-plate";
import { PlacesMap, type Area } from "@/components/crm/properties/map";
import { statusTone } from "@/components/crm/records/shared";
import { useFormat, useWorkspace } from "@/components/invizo/layout/workspace-context";
import { EmptyState } from "@/components/invizo/ui/empty-state";
import { LoadError } from "@/components/invizo/ui/load-error";
import { StatusPill } from "@/components/invizo/ui/status-pill";
import { request } from "@/lib/http/client";
import { useT } from "@/lib/i18n/client";
import type { MapPoints } from "@/lib/properties/points";
import type { RecordView } from "@/lib/records/engine";

/** The words that describe a home in a short line: status, price, rooms and size. */
function useHomeWords() {
  const t = useT("properties");
  const r = useT("records");
  const format = useFormat();
  return (values: Record<string, unknown>) => {
    const { price, currency, purpose, bedrooms, interiorSize, lotSize, type, area, city } = values;
    const size = interiorSize ?? lotSize;
    return {
      status: r(`status_${values.status}` as "status_ACTIVE"),
      price: price ? format.price(String(price), String(currency), purpose) : t("noPrice"),
      place: [area, city].filter(Boolean).join(", "),
      facts: [
        type && r(`type_${type}` as "type_house"),
        typeof bedrooms === "number" && t("rooms", { count: bedrooms }),
        size && format.area(Number(size)),
      ]
        .filter(Boolean)
        .join(", "),
    };
  };
}

export function PhotoGrid({ rows }: { rows: RecordView[] }) {
  const t = useT("properties");
  const words = useHomeWords();
  return (
    <ul className="home-grid">
      {rows.map((row, index) => {
        const { status, price, place, facts } = words(row.values);
        return (
          <li key={row.id} className="home-card">
            {row.photo ? (
              // The street below names the property. The sizes were made when the photo was uploaded.
              // eslint-disable-next-line @next/next/no-img-element
              <img src={row.photo} alt="" width={480} height={360} loading={index < 8 ? "eager" : "lazy"} />
            ) : (
              <span className="home-card-none">{t("noPhoto")}</span>
            )}
            <div className="home-card-text">
              <Link href={`/properties/${row.id}`}>{row.name}</Link>
              <span className="muted">{place}</span>
              <span className="home-card-price num">{price}</span>
              <span className="muted">{facts}</span>
              <span>
                <StatusPill tone={statusTone(row.values.status)}>{status}</StatusPill>
              </span>
            </div>
          </li>
        );
      })}
    </ul>
  );
}

const SIDES = { south: "f.latitudeMin", north: "f.latitudeMax", west: "f.longitudeMin", east: "f.longitudeMax" } as const;

/** The searched map area, kept in the address like every other filter. */
export function areaFrom(read: (key: string) => string | null): Area | null {
  const side = (key: keyof typeof SIDES) => Number(read(SIDES[key]) || NaN);
  const area = { south: side("south"), north: side("north"), west: side("west"), east: side("east") };
  return Object.values(area).every(Number.isFinite) ? area : null;
}
export const areaKeys = (area: Area | null): Record<string, string | null> =>
  Object.fromEntries(
    (Object.keys(SIDES) as (keyof typeof SIDES)[]).map((key) => [SIDES[key], area ? area[key].toFixed(5) : null]),
  );

/** "480K" fits on a pin; the exact price is on the plate. */
function useShortPrice() {
  const format = useFormat();
  return (price: string, currency: string) => {
    const value = Number(price);
    if (value < 10_000) return format.money(value, currency);
    const [size, letter] = value >= 1_000_000 ? [1_000_000, "M"] : [1000, "K"];
    return `${format.money(Math.round((value / size) * 100) / 100, currency)}${letter}`;
  };
}

/** The list on a map, with the chosen or first properties beside it. */
export function ListMap({
  query,
  rows,
  area,
  onArea,
  onList,
}: {
  query: string;
  /** The page of the list, which knows the photos. */
  rows: RecordView[];
  area: Area | null;
  onArea: (area: Area | null) => void;
  onList: () => void;
}) {
  const t = useT("properties");
  const c = useT("common");
  const words = useHomeWords();
  const short = useShortPrice();
  const { mapStyle } = useWorkspace();
  const [selected, setSelected] = useState<string | null>(null);
  const [moved, setMoved] = useState<Area | null>(null);
  const found = useQuery({
    queryKey: ["records", "properties", "points", query],
    queryFn: () => request<MapPoints>(`/api/properties/points?${query}`),
    placeholderData: keepPreviousData,
    enabled: Boolean(mapStyle),
  });
  const points = found.data?.points;
  const places = useMemo(
    () =>
      (points ?? []).map(({ id, name, latitude, longitude, price, currency }) => ({
        ...{ id, name, latitude, longitude },
        label: price ? short(price, currency) : t("noPrice"),
      })),
    // The words follow the language, which does not change while the page is open.
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [points],
  );
  if (!mapStyle)
    return (
      <EmptyState
        title={t("mapNoneTitle")}
        body={t("mapNoneBody")}
        action={
          <button type="button" className="shell-btn" onClick={onList}>
            {t("mapShowList")}
          </button>
        }
      />
    );
  if (found.isError && !points)
    return (
      <LoadError
        message={`${c("loadFailed", { what: t("mapThe") })} ${c("loadFailedWhy")}`}
        onRetry={() => void found.refetch()}
      />
    );
  if (!points) return <p role="status">{c("loading")}</p>;
  const photos = new Map(rows.map((row) => [row.id, row.photo]));
  const beside = [...points].sort((a, b) => Number(b.id === selected) - Number(a.id === selected)).slice(0, 50);
  const notes = [
    found.data!.unplaced > 0 && t("mapUnplaced", { count: found.data!.unplaced }),
    found.data!.more && t("mapMore"),
  ].filter(Boolean);
  return (
    <div className="map-page">
      <div className="map-side">
        {points.length ? (
          <ul className="map-list" aria-busy={found.isFetching}>
            {beside.map((point) => {
              const { status, price } = words(point);
              return (
                <li key={point.id} data-on={point.id === selected || undefined}>
                  <AddressPlate
                    street={point.name}
                    area={point.area ?? ""}
                    status={status}
                    tone={statusTone(point.status)}
                    price={price}
                    photo={photos.get(point.id)}
                    noPhoto={t("noPhoto")}
                    href={`/properties/${point.id}`}
                  />
                </li>
              );
            })}
          </ul>
        ) : (
          <EmptyMap />
        )}
        {notes.length ? <p className="muted">{notes.join(" ")}</p> : null}
      </div>
      <div className="map-main">
        <PlacesMap
          styleUrl={mapStyle}
          places={places}
          selected={selected}
          start={area}
          title={t("mapLabel")}
          groupTitle={(count) => t("mapGroup", { count })}
          failed={t("mapFailed")}
          onSelect={setSelected}
          onMove={setMoved}
        />
        {moved || area ? (
          <div className="map-actions">
            {moved ? (
              <button
                type="button"
                className="shell-btn"
                data-variant="primary"
                onClick={() => {
                  onArea(moved);
                  setMoved(null);
                }}
              >
                {t("mapSearch")}
              </button>
            ) : null}
            {area ? (
              <button type="button" className="shell-btn" onClick={() => onArea(null)}>
                {t("mapAnywhere")}
              </button>
            ) : null}
          </div>
        ) : null}
      </div>
    </div>
  );
}

function EmptyMap() {
  const r = useT("records");
  return <EmptyState title={r("filteredTitle")} body={r("filteredBody")} />;
}
