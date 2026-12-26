"use client";

import { createContext, useContext, useMemo, type ReactNode } from "react";
import type { LevelAction, RecordType, ReachPermission, SwitchPermission } from "@/lib/access/permissions";
import { useLocale, useT } from "@/lib/i18n/client";
import { formatDate, intlTag, formatMoney, formatNumber, formatPercent, formatRelative } from "@/lib/i18n/format";

export type WorkspaceInfo = {
  id: string;
  name: string;
  timeZone: string;
  country: string;
  currency: string;
  areaUnit: string;
  /** First day in calendars, 1 for Monday to 7 for Sunday. */
  weekStart: number;
  userId: string;
  userName: string;
  admin: boolean;
  /** Offices this person may choose between. Empty with one office, or when they see one only. */
  branches: { id: string; name: string }[];
  /** What the person may do with at least some records, as "lead:create", and special permissions, as "export". */
  offers: string[];
  /** Name and password are not changed here: company account, or an admin logged in as someone else. */
  accountLocked: boolean;
  /** Set while an admin is logged in as this person. */
  acting: boolean;
  /** Set in the public demo, which says so on every page. */
  demo: boolean;
  /** Address of the map style the installation uses, or null when there is none. */
  mapStyle: string | null;
  /** Whether an address can be turned into a position. */
  addressLookup: boolean;
};

const WorkspaceContext = createContext<WorkspaceInfo | null>(null);

export function WorkspaceProvider({ value, children }: { value: WorkspaceInfo; children: ReactNode }) {
  return <WorkspaceContext.Provider value={value}>{children}</WorkspaceContext.Provider>;
}

export function useWorkspace(): WorkspaceInfo {
  const found = useContext(WorkspaceContext);
  if (!found) throw new Error("useWorkspace needs the signed-in layout");
  return found;
}

type Offer = `${RecordType}:${LevelAction | "create"}` | ReachPermission | SwitchPermission;

/** Whether to offer an action at all. The server checks every record again. */
export function useOffers(): (offer: Offer) => boolean {
  const { offers } = useWorkspace();
  return useMemo(() => {
    const known = new Set(offers);
    return (offer) => known.has(offer);
  }, [offers]);
}

type When = Date | string | number;

/** Dates in the workspace's time zone, money and sizes the way the workspace writes them. */
export function useFormat() {
  const locale = useLocale();
  const t = useT("common");
  const { timeZone, currency, areaUnit } = useWorkspace();
  return useMemo(() => {
    const money = (value: number | string, unit = currency) =>
      formatMoney(locale, Number(value), unit, { maximumFractionDigits: Number(value) % 1 === 0 ? 0 : 2 });
    return {
      date: (value: When) => formatDate(locale, value, { dateStyle: "medium", timeZone }),
      day: (value: When) => formatDate(locale, value, { weekday: "short", month: "short", day: "numeric", timeZone }),
      month: (value: When) => formatDate(locale, value, { month: "long", year: "numeric", timeZone }),
      time: (value: When) => formatDate(locale, value, { timeStyle: "short", timeZone }),
      dateTime: (value: When) => formatDate(locale, value, { dateStyle: "medium", timeStyle: "short", timeZone }),
      ago: (value: When) => formatRelative(locale, value),
      number: (value: number) => formatNumber(locale, value),
      percent: (value: number) => formatPercent(locale, value / 100, { maximumFractionDigits: 2 }),
      money,
      /** Names in a row, with the comma of the language. */
      list: (names: string[]) => new Intl.ListFormat(intlTag(locale), { style: "short", type: "unit" }).format(names),
      /** What a home costs: a rent is told as "a month". */
      price: (value: number | string, unit: string, purpose: unknown) =>
        purpose === "RENT" ? t("perMonth", { price: money(value, unit) }) : money(value, unit),
      area: (value: number | string, unit = areaUnit) =>
        `${formatNumber(locale, Number(value), { maximumFractionDigits: 1 })} ${unit === "sqft" ? "sq ft" : "m²"}`,
    };
  }, [locale, t, timeZone, currency, areaUnit]);
}
