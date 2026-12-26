"use client";

import { useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { Outcomes } from "@/components/crm/automation/run-list";
import { useRuleTexts } from "@/components/crm/automation/words";
import { Card } from "@/components/invizo/ui/card";
import { CardHeader } from "@/components/invizo/ui/card-header";
import { SelectField } from "@/components/invizo/ui/field";
import { QueryState } from "@/components/invizo/ui/query-state";
import { conditionWords } from "@/lib/automation/sentence";
import type { Trial } from "@/lib/automation/store";
import type { RuleInput, RuleNames } from "@/lib/automation/types";
import { request } from "@/lib/http/client";
import { useSave } from "@/lib/http/use-save";
import { useT } from "@/lib/i18n/client";

/** Goes through the rule as it stands in the editor, saved or not, for one real record. */
export function TryPanel({ draft, ruleId, names }: { draft: RuleInput; ruleId: string | null; names: RuleNames }) {
  const t = useT("automation");
  const texts = useRuleTexts();
  const type = draft.recordType;
  const query = useQuery({
    queryKey: ["automation-records", type],
    queryFn: () => request<{ records: { id: string; name: string }[] }>(`/api/automation/records?type=${type}`),
  });
  const [chosen, setChosen] = useState("");
  // The rule as it was tried: a later change makes the outcome old.
  const [tried, setTried] = useState<{ rule: RuleInput; outcome: Trial } | null>(null);
  const attempt = useSave(
    (recordId: string) =>
      request<Trial>("/api/automation/try", {
        method: "POST",
        body: { rule: { ...draft, name: draft.name || t("newName") }, ruleId, recordId },
      }),
    { quiet: true, onDone: (outcome) => setTried({ rule: draft, outcome }) },
  );
  const outcome = tried?.rule === draft ? tried.outcome : null;
  const fault = Object.values((attempt.fields ?? {}) as Record<string, string>)[0];
  return (
    <Card className="rule-try">
      <CardHeader>{t("tryTitle")}</CardHeader>
      <div className="ui-card-body ui-form">
        <p className="muted">{t("tryBody")}</p>
        <QueryState query={query} what={t("tryRecord")}>
          {({ records }) =>
            records.length ? (
              <>
                <SelectField
                  label={t("tryRecord")}
                  value={chosen || records[0]!.id}
                  options={records.map(({ id, name }) => ({ value: id, label: name }))}
                  onChange={(id) => {
                    setChosen(id);
                    setTried(null);
                  }}
                />
                <div>
                  <button
                    type="button"
                    className="shell-btn"
                    disabled={attempt.busy}
                    onClick={() => void attempt.run(chosen || records[0]!.id)}
                  >
                    {t("tryRun")}
                  </button>
                </div>
              </>
            ) : (
              <p>{t("tryNone")}</p>
            )
          }
        </QueryState>
        <div aria-live="polite" className="ui-form">
          {attempt.error ? <p className="ui-error">{fault ?? attempt.error.message}</p> : null}
          {outcome?.conditions.length ? (
            <div>
              <h3 className="ui-label">{t("tryConditions")}</h3>
              <ul className="rule-outcomes">
                {draft.conditions.map((entry, i) => (
                  <li key={i}>
                    <span>
                      <strong>{t(outcome.conditions[i] ? "yes" : "no")}</strong>: {conditionWords(texts, names, type, entry)}
                    </span>
                  </li>
                ))}
              </ul>
            </div>
          ) : null}
          {outcome ? (
            <div>
              <h3 className="ui-label">{t("tryWould")}</h3>
              {!outcome.starts ? (
                <p>{t("tryNot")}</p>
              ) : outcome.results.length ? (
                <>
                  <Outcomes results={outcome.results} names={names} type={type} trial />
                  {draft.steps.some((step) => step.do === "wait") ? <p className="muted">{t("tryWaits")}</p> : null}
                </>
              ) : (
                <p>{t("tryNoSteps")}</p>
              )}
            </div>
          ) : null}
        </div>
      </div>
    </Card>
  );
}
