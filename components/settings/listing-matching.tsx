"use client";

import { useState } from "react";
import { useFieldLabel } from "@/components/crm/records/shared";
import { Card } from "@/components/invizo/ui/card";
import { CardHeader } from "@/components/invizo/ui/card-header";
import { SelectField, TextField } from "@/components/invizo/ui/field";
import { FEEDS, FEEDS_KEY } from "@/components/settings/listing-sources";
import { request } from "@/lib/http/client";
import { useSave } from "@/lib/http/use-save";
import { useT } from "@/lib/i18n/client";
import { CHOICE_FIELDS, EXTRA_FIELDS, FEED_FIELDS, type ChoiceField, type Mapping } from "@/lib/listings/shape";
import type { Layout } from "@/lib/listings/read";
import type { SourceView } from "@/lib/listings/sources";
import { DEFINITIONS } from "@/lib/records/definitions";

const definitionOf = (field: string) => DEFINITIONS.properties.fields.find((entry) => entry.name === field);

/** The name of a field of a home, as the property page calls it. */
export function useFeedField() {
  const t = useT("listings");
  const labelOf = useFieldLabel();
  const others: Record<string, string> = {
    ...{ id: t("fieldId"), photos: t("photos"), office: t("fieldOffice"), updatedAt: t("fieldUpdatedAt") },
  };
  return (field: string): string => {
    const known = definitionOf(field);
    return known ? labelOf(known) : (others[field] ?? field);
  };
}

export function useFeedWord() {
  const t = useT("listings");
  const r = useT("records");
  return (field: string, value: string): string => {
    if (field === "status" && value === "gone") return t("gone");
    if (value === "true") return r("yes");
    return definitionOf(field)?.options?.includes(value) ? r(`${field}_${value}` as "status_NEW") : value;
  };
}

const ALWAYS = "always:";

/** What the parts and words of a file mean here. The fixed formats only need words. */
export function ListingMatching({ source, onSaved }: { source: SourceView; onSaved: () => void }) {
  const t = useT("listings");
  const labelOf = useFeedField();
  const wordOf = useFeedWord();
  const path = `${FEEDS}/${source.id}`;
  const own = source.format === "custom";
  const [mapping, setMapping] = useState<Mapping>(source.mapping);
  const [layout, setLayout] = useState<Layout | null>(null);
  const look = useSave(
    (list?: string) =>
      request<{ layout: Layout; guess: Mapping }>(
        `${path}/layout${list === undefined ? "" : `?${new URLSearchParams({ list })}`}`,
      ),
    {
      quiet: true,
      onDone: (found, list) => {
        setLayout(found.layout);
        const fresh = list !== undefined || !Object.keys(mapping.fields).length;
        if (fresh) setMapping({ ...mapping, list: list ?? found.guess.list, id: found.guess.id, fields: found.guess.fields });
      },
    },
  );
  const save = useSave(() => request(`${path}/mapping`, { method: "PUT", body: mapping }), {
    done: t("matchingSaved"),
    refresh: [FEEDS_KEY],
    onDone: onSaved,
  });
  if (!own && !source.unknown.length && !Object.keys(mapping.values).length) return null;
  const choices = (field: ChoiceField) => [
    ...definitionOf(field)!.options!.map((value) => ({ value, label: wordOf(field, value) })),
    ...(field === "status" ? [{ value: "gone", label: t("gone") }] : []),
  ];
  const places = (chosen?: string) => {
    const found = layout?.fields ?? [];
    return [
      { value: "", label: t("notInFile") },
      ...(chosen && !found.some((entry) => entry.at === chosen) ? [{ value: chosen, label: chosen }] : []),
      ...found.map(({ at, examples }) => ({ value: at, label: examples.length ? `${at} (${examples[0].slice(0, 40)})` : at })),
    ];
  };
  // Words that were matched before stay here, so that a wrong choice can be corrected.
  const words = [
    ...source.unknown,
    ...CHOICE_FIELDS.flatMap((field) =>
      Object.keys(source.mapping.values[field] ?? {})
        .filter((value) => !source.unknown.some((entry) => entry.field === field && entry.value === value))
        .map((value) => ({ field, value, homes: 0 })),
    ),
  ] as { field: ChoiceField; value: string; homes: number }[];
  const shown = own && (layout || Object.keys(mapping.fields).length > 0);
  return (
    <Card>
      <CardHeader
        actions={
          own ? (
            <button
              type="button"
              className="shell-btn"
              data-size="sm"
              disabled={look.busy}
              onClick={() => void look.run(undefined)}
            >
              {t("matchingLoad")}
            </button>
          ) : null
        }
      >
        {t("matching")}
      </CardHeader>
      <form
        className="ui-card-body ui-form"
        onSubmit={(event) => {
          event.preventDefault();
          void save.run();
        }}
      >
        {own ? <p>{t("matchingBody")}</p> : null}
        {look.error ? (
          <div className="ui-notice" data-tone="danger" role="alert">
            {look.error.message}
          </div>
        ) : null}
        {shown ? (
          <>
            {layout && layout.lists.length > 1 ? (
              <SelectField
                label={t("list")}
                value={mapping.list ?? ""}
                onChange={(list) => void look.run(list)}
                options={layout.lists.map(({ at, count }) => ({ value: at, label: t("listEntry", { at: at || "/", count }) }))}
              />
            ) : null}
            <div className="feed-fields">
              <SelectField
                label={t("idField")}
                value={mapping.id ?? ""}
                onChange={(id) => setMapping({ ...mapping, id: id || undefined })}
                options={places(mapping.id)}
              />
              {[...FEED_FIELDS, ...EXTRA_FIELDS].map((field) => {
                const choice = (CHOICE_FIELDS as readonly string[]).includes(field) ? (field as ChoiceField) : null;
                const always = choice && mapping.always[choice];
                return (
                  <SelectField
                    key={field}
                    label={labelOf(field)}
                    value={always ? ALWAYS + always : (mapping.fields[field] ?? "")}
                    onChange={(next) => {
                      const fields = { ...mapping.fields };
                      const fixed = { ...mapping.always };
                      delete fields[field];
                      if (choice) delete fixed[choice];
                      if (choice && next.startsWith(ALWAYS)) fixed[choice] = next.slice(ALWAYS.length);
                      else if (next) fields[field] = next;
                      setMapping({ ...mapping, fields, always: fixed });
                    }}
                    options={[
                      ...places(mapping.fields[field]),
                      ...(choice
                        ? choices(choice)
                            .filter(({ value }) => value !== "gone")
                            .map(({ value, label }) => ({ value: ALWAYS + value, label: t("always", { value: label }) }))
                        : []),
                    ]}
                  />
                );
              })}
              <TextField
                label={t("currency")}
                hint={t("currencyFromFile")}
                optional
                value={mapping.currency ?? ""}
                onChange={(currency) => setMapping({ ...mapping, currency: currency.toUpperCase().trim() || undefined })}
                maxLength={3}
                pattern="[A-Z]{3}"
              />
              <SelectField
                label={t("sizeUnit")}
                value={mapping.sizeUnit ?? ""}
                onChange={(unit) => setMapping({ ...mapping, sizeUnit: (unit || undefined) as Mapping["sizeUnit"] })}
                options={[
                  { value: "", label: t("sizeUnitWorkspace") },
                  { value: "sqm", label: t("size_sqm") },
                  { value: "sqft", label: t("size_sqft") },
                ]}
              />
            </div>
          </>
        ) : null}
        {words.length ? (
          <div>
            <h3>{t("words")}</h3>
            <p className="muted">{t("wordsBody")}</p>
          </div>
        ) : null}
        <div className="feed-fields">
          {words.map(({ field, value, homes }) => (
            <SelectField
              key={`${field}:${value}`}
              label={t("wordMeaning", { field: labelOf(field), value })}
              hint={homes ? t("wordHomes", { count: homes }) : undefined}
              value={mapping.values[field]?.[value] ?? ""}
              onChange={(next) => {
                const known = { ...mapping.values[field] };
                if (next) known[value] = next;
                else delete known[value];
                setMapping({ ...mapping, values: { ...mapping.values, [field]: known } });
              }}
              options={[{ value: "", label: t("choose") }, ...choices(field)]}
            />
          ))}
        </div>
        {shown || words.length ? (
          <div className="ui-actions">
            <button type="submit" className="shell-btn" data-variant="primary" disabled={save.busy}>
              {save.busy ? t("running") : t("matchingSave")}
            </button>
          </div>
        ) : null}
      </form>
    </Card>
  );
}
