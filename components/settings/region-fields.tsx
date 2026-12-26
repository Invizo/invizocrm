"use client";

import { SelectField } from "@/components/invizo/ui/field";
import { usualIn } from "@/lib/regions";
import { useT } from "@/lib/i18n/client";

export type Region = {
  country: string;
  currency: string;
  timeZone: string;
  areaUnit: string;
  weekStart: number;
  postalCodeFirst: boolean;
};
export type RegionChoices = Record<"countries" | "currencies" | "timeZones", { value: string; label: string }[]>;

/** Country, currency, time zone and size unit: at setup and in the workspace settings. */
export function RegionFields({
  value,
  onChange,
  choices,
  errors = {},
  currencyHint,
}: {
  value: Region;
  onChange: (next: Partial<Region>) => void;
  choices: RegionChoices;
  errors?: Record<string, string>;
  currencyHint?: string;
}) {
  const t = useT("auth");
  return (
    <>
      <div className="ui-form-row">
        <SelectField
          label={t("country")}
          hint={t("countryHint")}
          value={value.country}
          onChange={(country) => onChange({ country, ...usualIn(country) })}
          options={choices.countries}
          error={errors.country}
        />
        <SelectField
          label={t("timeZone")}
          value={value.timeZone}
          onChange={(timeZone) => onChange({ timeZone })}
          options={choices.timeZones}
          error={errors.timeZone}
        />
      </div>
      <div className="ui-form-row">
        <SelectField
          label={t("currency")}
          hint={currencyHint}
          value={value.currency}
          onChange={(currency) => onChange({ currency })}
          options={choices.currencies}
          error={errors.currency}
        />
        <SelectField
          label={t("areaUnit")}
          value={value.areaUnit}
          onChange={(areaUnit) => onChange({ areaUnit })}
          options={[
            { value: "sqft", label: t("sqft") },
            { value: "sqm", label: t("sqm") },
          ]}
        />
      </div>
      <div className="ui-form-row">
        <SelectField
          label={t("weekStart")}
          value={String(value.weekStart)}
          onChange={(weekStart) => onChange({ weekStart: Number(weekStart) })}
          options={[1, 6, 7].map((day) => ({ value: String(day), label: t(`weekStart_${day as 1 | 6 | 7}`) }))}
        />
        <SelectField
          label={t("addressOrder")}
          value={value.postalCodeFirst ? "code" : "town"}
          onChange={(order) => onChange({ postalCodeFirst: order === "code" })}
          options={[
            { value: "town", label: t("townFirst") },
            { value: "code", label: t("codeFirst") },
          ]}
        />
      </div>
    </>
  );
}
