"use client";

import { useState } from "react";
import { X } from "lucide-react";
import { Card } from "@/components/invizo/ui/card";
import { SelectField, TextField } from "@/components/invizo/ui/field";
import { PageHeader } from "@/components/invizo/ui/page-header";
import { PickList } from "@/components/settings/pick-list";
import { request } from "@/lib/http/client";
import { useSave } from "@/lib/http/use-save";
import { useT } from "@/lib/i18n/client";
import type { LeadRulesView } from "@/lib/records/leads";

type Person = { id: string; name: string };

export function LeadRulesSettings({ initial, people }: { initial: LeadRulesView; people: Person[] }) {
  const t = useT("records");
  const c = useT("common");
  const [rule, setRule] = useState(initial.rule);
  const [agentIds, setAgentIds] = useState(initial.agentIds);
  const [areas, setAreas] = useState(() => Object.entries(initial.areas).map(([area, agent], key) => ({ key, area, agent })));
  const [nextKey, setNextKey] = useState(areas.length);
  const save = useSave(
    () =>
      request("/api/lead-rules", {
        method: "PUT",
        body: {
          rule,
          agentIds,
          areas: Object.fromEntries(
            areas.filter((row) => row.area.trim() && row.agent).map((row) => [row.area.trim(), row.agent]),
          ),
        },
      }),
    { quiet: true, done: t("saved") },
  );
  const change = (key: number, next: Partial<{ area: string; agent: string }>) =>
    setAreas(areas.map((row) => (row.key === key ? { ...row, ...next } : row)));
  return (
    <form
      style={{ display: "contents" }}
      onSubmit={(event) => {
        event.preventDefault();
        void save.run();
      }}
    >
      <PageHeader title={t("leadRules")} subtitle={t("leadRulesBody")} />
      <Card>
        <div className="ui-card-body ui-form">
          <SelectField
            label={t("leadRule")}
            value={rule}
            onChange={(next) => setRule(next as LeadRulesView["rule"])}
            options={(["UNASSIGNED", "NEXT_IN_TURN", "BY_AREA"] as const).map((value) => ({
              value,
              label: t(`leadRule_${value}`),
            }))}
          />
          {rule === "NEXT_IN_TURN" ? (
            <>
              <PickList
                legend={t("leadAgents")}
                hint={t("leadAgentsHint")}
                items={people}
                chosen={agentIds}
                onChange={setAgentIds}
                empty=""
              />
              {save.fields.agentIds ? (
                <p role="alert" className="ui-error">
                  {save.fields.agentIds}
                </p>
              ) : null}
            </>
          ) : null}
          {rule === "BY_AREA" ? (
            <>
              <p className="ui-hint">{t("leadAreasHint")}</p>
              {areas.map((row) => (
                <div key={row.key} className="crm-pair">
                  <TextField
                    label={t("leadArea")}
                    value={row.area}
                    maxLength={60}
                    onChange={(area) => change(row.key, { area })}
                  />
                  <SelectField
                    label={t("leadAreaAgent")}
                    value={row.agent}
                    onChange={(agent) => change(row.key, { agent })}
                    options={[
                      { value: "", label: t("choose") },
                      ...people.map((person) => ({ value: person.id, label: person.name })),
                    ]}
                  />
                  <button
                    type="button"
                    className="shell-icon-btn"
                    data-variant="ghost"
                    aria-label={`${t("leadAreaRemove")} ${row.area}`}
                    onClick={() => setAreas(areas.filter((other) => other.key !== row.key))}
                  >
                    <X size={18} strokeWidth={1.75} aria-hidden />
                  </button>
                </div>
              ))}
              <div>
                <button
                  type="button"
                  className="shell-btn"
                  onClick={() => {
                    setAreas([...areas, { key: nextKey, area: "", agent: "" }]);
                    setNextKey(nextKey + 1);
                  }}
                >
                  {t("leadAreaAdd")}
                </button>
              </div>
            </>
          ) : null}
          {save.error && !Object.keys(save.fields).length ? (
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
