"use client";

import "maplibre-gl/dist/maplibre-gl.css";
import type { LngLatBounds, Map as MapView, Marker } from "maplibre-gl";
import { useEffect, useRef, useState } from "react";
import { groupSpots } from "@/lib/properties/map-groups";

export type Place = { id: string; name: string; label: string; latitude: number; longitude: number };
export type Area = { south: number; north: number; west: number; east: number };

const APART = 64;

const areaOf = (bounds: LngLatBounds): Area => ({
  south: Math.max(-90, bounds.getSouth()),
  north: Math.min(90, bounds.getNorth()),
  west: Math.max(-180, bounds.getWest()),
  east: Math.min(180, bounds.getEast()),
});

/**
 * A map with one button per place. Places too close together become one button that zooms in, so every place can be
 * reached with the keyboard as well.
 */
export function PlacesMap({
  styleUrl,
  places,
  selected,
  start,
  title,
  groupTitle,
  failed,
  onSelect,
  onMove,
}: {
  styleUrl: string;
  places: Place[];
  selected?: string | null;
  /** Where the map opens. Without it, it shows all places. */
  start?: Area | null;
  title: string;
  groupTitle: (count: number) => string;
  failed: string;
  onSelect?: (id: string) => void;
  /** Called after the person moved the map, not when it moved by itself. */
  onMove?: (area: Area) => void;
}) {
  const box = useRef<HTMLDivElement>(null);
  const [view, setView] = useState<{ map: MapView; Marker: typeof Marker } | null>(null);
  const [broken, setBroken] = useState(false);
  const calls = useRef({ onSelect, onMove, groupTitle, selected });
  useEffect(() => {
    calls.current = { onSelect, onMove, groupTitle, selected };
  });
  const first = useRef({ places, start });

  useEffect(() => {
    let map: MapView | undefined;
    let gone = false;
    void import("maplibre-gl")
      .then((library) => {
        if (gone || !box.current) return;
        library.setWorkerUrl(new URL("maplibre-gl/dist/maplibre-gl-worker.mjs", import.meta.url).href);
        const { places: known, start: area } = first.current;
        const bounds = new library.LngLatBounds();
        if (area) bounds.extend([area.west, area.south]).extend([area.east, area.north]);
        else for (const place of known) bounds.extend([place.longitude, place.latitude]);
        map = new library.Map({
          container: box.current,
          style: styleUrl,
          ...(bounds.isEmpty()
            ? {}
            : { bounds, fitBoundsOptions: { padding: area ? 0 : { top: 56, bottom: 56, left: 56, right: 96 }, maxZoom: 15 } }),
          attributionControl: { compact: true },
          // One finger scrolls the page, two move the map.
          cooperativeGestures: true,
          dragRotate: false,
          pitchWithRotate: false,
        });
        map.touchZoomRotate.disableRotation();
        map.addControl(new library.NavigationControl({ showCompass: false }), "top-right");
        map.on("moveend", (event) => {
          if ((event as { originalEvent?: unknown }).originalEvent) calls.current.onMove?.(areaOf(map!.getBounds()));
        });
        let loaded = false;
        map.on("error", () => !loaded && setBroken(true));
        map.once("load", () => {
          loaded = true;
          setBroken(false);
        });
        setView({ map, Marker: library.Marker });
      })
      .catch(() => setBroken(true));
    return () => {
      gone = true;
      map?.remove();
      setView(null);
    };
  }, [styleUrl]);

  useEffect(() => {
    if (!view) return;
    const { map } = view;
    const shown = new Map<string, Marker>();
    const byId = new Map(places.map((place) => [place.id, place]));
    const draw = () => {
      const seen = map.getBounds();
      const spots = places
        .filter((place) => seen.contains([place.longitude, place.latitude]))
        .map((place) => ({ id: place.id, ...pick(map.project([place.longitude, place.latitude])) }));
      const groups = new Map(groupSpots(spots, APART).map((ids) => [ids.join(), ids]));
      for (const [key, marker] of shown)
        if (!groups.has(key)) {
          marker.remove();
          shown.delete(key);
        }
      for (const [key, ids] of groups) {
        if (shown.has(key)) continue;
        const place = byId.get(ids[0])!;
        const button = document.createElement("button");
        button.type = "button";
        button.className = "map-pin";
        button.dataset.place = ids.length === 1 ? place.id : "";
        button.toggleAttribute("data-on", ids.length === 1 && place.id === calls.current.selected);
        button.textContent = ids.length === 1 ? place.label : String(ids.length);
        const name = ids.length === 1 ? place.name : calls.current.groupTitle(ids.length);
        button.title = name;
        button.addEventListener("click", (event) => {
          event.stopPropagation();
          if (ids.length === 1) return calls.current.onSelect?.(place.id);
          map.easeTo({ center: [place.longitude, place.latitude], zoom: map.getZoom() + 2 }, { originalEvent: event });
        });
        const marker = new view.Marker({ element: button }).setLngLat([place.longitude, place.latitude]).addTo(map);
        // The library names every marker "Map marker".
        button.setAttribute("aria-label", ids.length === 1 ? `${name}, ${place.label}` : name);
        shown.set(key, marker);
      }
    };
    draw();
    map.on("moveend", draw);
    return () => {
      map.off("moveend", draw);
      for (const marker of shown.values()) marker.remove();
    };
  }, [view, places]);

  useEffect(() => {
    for (const pin of box.current?.querySelectorAll<HTMLElement>(".map-pin") ?? [])
      pin.toggleAttribute("data-on", Boolean(selected) && pin.dataset.place === selected);
  }, [selected, view, places]);

  return (
    <div className="map">
      <div ref={box} className="map-box" role="region" aria-label={title} />
      {broken ? (
        <p role="alert" className="map-failed">
          {failed}
        </p>
      ) : null}
    </div>
  );
}

const pick = ({ x, y }: { x: number; y: number }) => ({ x, y });
