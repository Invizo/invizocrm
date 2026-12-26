"use client";

import { useQuery } from "@tanstack/react-query";
import { useState } from "react";
import { Card } from "@/components/invizo/ui/card";
import { CardHeader } from "@/components/invizo/ui/card-header";
import { askFirst } from "@/components/invizo/ui/confirm";
import { SelectField } from "@/components/invizo/ui/field";
import { PageHeader } from "@/components/invizo/ui/page-header";
import { QueryState } from "@/components/invizo/ui/query-state";
import { request } from "@/lib/http/client";
import { useSave } from "@/lib/http/use-save";
import { useT } from "@/lib/i18n/client";
import type { Affected, Periods } from "@/lib/operations/retention";

const KEY = ["retention"];
const KINDS = ["leads", "conversations", "logs"] as const;
const DAYS = [90, 180, 365, 730, 1095, 1825, 2555, 3650];
type View = { periods: Periods; mayChange: boolean };

export function DataSettings() {
  const t = useT("operations");
  const query = useQuery({ queryKey: KEY, queryFn: () => request<View>("/api/retention") });
  return (
    <>
      <PageHeader title={t("dataTitle")} />
      <QueryState query={query} what={t("dataTitle")}>
        {(view) => (
          <>
            <Keep key={JSON.stringify(view.periods)} {...view} />
            {view.mayChange ? <Export /> : null}
          </>
        )}
      </QueryState>
    </>
  );
}

function Keep({ periods, mayChange }: View) {
  const t = useT("operations");
  const [values, setValues] = useState(periods);
  const save = useSave(
    async () => {
      const shorter = KINDS.filter((kind) => {
        const [next, now] = [values[kind], periods[kind]];
        return next !== null && (now === null || next < now);
      });
      if (shorter.length) {
        const affected = await request<Affected>("/api/retention", { body: values });
        const parts = shorter.filter((kind) => affected[kind]).map((kind) => t(`affected_${kind}`, { count: affected[kind] }));
        if (parts.length && !(await askFirst(`${parts.join(" ")} ${t("affectedEnd")}`, t("affectedConfirm")))) return false;
      }
      await request("/api/retention", { method: "PUT", body: { ...values, confirmed: true } });
      return true;
    },
    { done: (saved) => (saved ? t("periodsSaved") : null), refresh: [KEY] },
  );
  return (
    <Card>
      <CardHeader>{t("keepTitle")}</CardHeader>
      <form
        className="ui-card-body ui-form"
        onSubmit={(event) => {
          event.preventDefault();
          void save.run();
        }}
      >
        <p className="muted">{t("keepBody")}</p>
        {KINDS.map((kind) => (
          <SelectField
            key={kind}
            label={t(`keep_${kind}`)}
            hint={t(`keep_${kind}_hint`)}
            value={String(values[kind] ?? "")}
            disabled={!mayChange}
            onChange={(value) => setValues({ ...values, [kind]: value ? Number(value) : null })}
            options={[
              { value: "", label: t("keepAll") },
              ...DAYS.map((days) => ({ value: String(days), label: periodWords(t, days) })),
            ]}
          />
        ))}
        {save.error ? (
          <p className="ui-error" role="alert">
            {save.error.message}
          </p>
        ) : null}
        {mayChange ? (
          <div>
            <button
              type="submit"
              className="shell-btn"
              data-variant="primary"
              disabled={save.busy || JSON.stringify(values) === JSON.stringify(periods)}
            >
              {t("savePeriods")}
            </button>
          </div>
        ) : (
          <p className="ui-hint">{t("onlyAdmins")}</p>
        )}
      </form>
    </Card>
  );
}

const periodWords = (t: ReturnType<typeof useT<"operations">>, days: number) =>
  days < 365 ? t("days", { count: days }) : t("years", { count: Math.round(days / 365) });

function Export() {
  const t = useT("operations");
  return (
    <Card>
      <CardHeader>{t("exportTitle")}</CardHeader>
      <div className="ui-card-body ui-form">
        <p className="muted">{t("exportBody")}</p>
        <p className="muted">{t("exportWithout")}</p>
        <div>
          <a className="shell-btn" href="/api/export" download>
            {t("exportButton")}
          </a>
        </div>
      </div>
    </Card>
  );
}
