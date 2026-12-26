"use client";

import dynamic from "next/dynamic";
import { useMemo, useState } from "react";
import { useT } from "@/lib/i18n/client";

const PlacesMap = dynamic(() => import("@/components/crm/properties/map").then((module) => module.PlacesMap), { ssr: false });

/** Loaded on request: a map service learns the address of everyone who opens its map. */
export function PlaceMap({
  styleUrl,
  position,
  name,
  label,
}: {
  styleUrl: string;
  position: { latitude: number; longitude: number };
  name: string;
  label: string;
}) {
  const t = useT("listing");
  const [open, setOpen] = useState(false);
  const { latitude, longitude } = position;
  const places = useMemo(() => [{ id: "home", name, label, latitude, longitude }], [name, label, latitude, longitude]);
  if (!open)
    return (
      <div className="listing-map-ask">
        <button type="button" className="shell-btn" onClick={() => setOpen(true)}>
          {t("mapShow")}
        </button>
        <p>{t("mapFrom", { host: new URL(styleUrl).host })}</p>
      </div>
    );
  return (
    <div className="listing-map">
      <PlacesMap
        styleUrl={styleUrl}
        places={places}
        title={t("mapLabel", { name })}
        groupTitle={() => name}
        failed={t("mapFailed")}
      />
    </div>
  );
}
