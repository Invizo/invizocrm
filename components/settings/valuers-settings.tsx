"use client";

import { useState } from "react";
import { Card } from "@/components/invizo/ui/card";
import { CardHeader } from "@/components/invizo/ui/card-header";
import { TextField } from "@/components/invizo/ui/field";
import { PickList } from "@/components/settings/pick-list";
import type { ValuerView } from "@/lib/calendar/valuers";
import { request } from "@/lib/http/client";
import { useSave } from "@/lib/http/use-save";
import { useT } from "@/lib/i18n/client";
import { PROPERTY_TYPES } from "@/lib/records/definitions";

type Person = { id: string; name: string };
type Row = { areas: string; types: string[] };

/** Who visits owners to value a home, and where and what each of them values. */
export function ValuersSettings({ initial, people }: { initial: ValuerView[]; people: Person[] }) {
  const t = useT("records");
  const c = useT("common");
  const [rows, setRows] = useState<Record<string, Row>>(() =>
    Object.fromEntries(initial.map(({ userId, areas, types }) => [userId, { areas: areas.join(", "), types }])),
  );
  const chosen = people.filter((person) => rows[person.id]);
  const save = useSave(
    () =>
      request("/api/valuers", {
        method: "PUT",
        body: {
          valuers: chosen.map(({ id }) => ({
            userId: id,
            areas: rows[id].areas
              .split(",")
              .map((area) => area.trim())
              .filter(Boolean),
            types: rows[id].types,
          })),
        },
      }),
    { quiet: true, done: t("valuersSaved") },
  );
  const change = (id: string, next: Partial<Row>) => setRows({ ...rows, [id]: { ...rows[id], ...next } });
  const kinds = PROPERTY_TYPES.map((type) => ({ id: type, name: t(`type_${type}`) }));
  return (
    <form
      style={{ display: "contents" }}
      onSubmit={(event) => {
        event.preventDefault();
        void save.run();
      }}
    >
      <Card>
        <CardHeader>{t("valuers")}</CardHeader>
        <div className="ui-card-body ui-form">
          <p className="ui-hint">{t("valuersBody")}</p>
          <PickList
            legend={t("valuersPeople")}
            items={people}
            chosen={chosen.map(({ id }) => id)}
            onChange={(ids) => setRows(Object.fromEntries(ids.map((id) => [id, rows[id] ?? { areas: "", types: [] }])))}
            empty=""
          />
          {chosen.length === 0 ? <p className="ui-hint">{t("valuersNone")}</p> : null}
          {chosen.map(({ id, name }) => (
            <div key={id} role="group" aria-labelledby={`valuer-${id}`} className="valuer">
              <h3 id={`valuer-${id}`}>{name}</h3>
              <TextField
                label={t("valuerAreas")}
                value={rows[id].areas}
                maxLength={2000}
                hint={t("valuerAreasHint")}
                onChange={(areas) => change(id, { areas })}
              />
              <PickList
                legend={t("valuerTypes")}
                hint={t("valuerTypesHint")}
                items={kinds}
                chosen={rows[id].types}
                onChange={(types) => change(id, { types })}
                empty=""
              />
            </div>
          ))}
          {save.error ? (
            <p role="alert" className="ui-error">
              {save.error.message}
            </p>
          ) : null}
          <div className="ui-actions">
            <button type="submit" className="shell-btn" data-variant="primary" disabled={save.busy}>
              {c("save")}
            </button>
          </div>
        </div>
      </Card>
    </form>
  );
}
