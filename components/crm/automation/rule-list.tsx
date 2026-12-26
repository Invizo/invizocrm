"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useState } from "react";
import { useRuleTexts, AUTOMATION, RUNS } from "@/components/crm/automation/words";
import { useFormat } from "@/components/invizo/layout/workspace-context";
import { Card } from "@/components/invizo/ui/card";
import { CardHeader } from "@/components/invizo/ui/card-header";
import { Modal } from "@/components/invizo/ui/modal";
import { StatusPill } from "@/components/invizo/ui/status-pill";
import { useToast } from "@/components/invizo/ui/toast";
import { Toggle } from "@/components/invizo/ui/toggle";
import { sentenceOf } from "@/lib/automation/sentence";
import type { StarterKey } from "@/lib/automation/starters";
import type { AutomationView, RuleView } from "@/lib/automation/store";
import { writesToClients, type RuleNames, type RuleShape } from "@/lib/automation/types";
import { request } from "@/lib/http/client";
import { useSave } from "@/lib/http/use-save";
import { useT } from "@/lib/i18n/client";

export function Sentence({ shape, names }: { shape: RuleShape; names: RuleNames }) {
  const texts = useRuleTexts();
  return sentenceOf(texts, names, shape).map((part, i) =>
    part.strong ? <strong key={i}>{part.text}</strong> : <span key={i}>{part.text}</span>,
  );
}

/** On or off. Switching on shows the sentence first and says whether clients are written to. */
export function RuleSwitch({ rule, names }: { rule: RuleView; names: RuleNames }) {
  const t = useT("automation");
  const c = useT("common");
  const notify = useToast();
  const [asking, setAsking] = useState(false);
  const flip = useSave(
    (enabled: boolean) => request(`/api/automation/${rule.id}/switch`, { method: "POST", body: { enabled } }),
    {
      done: (_output, enabled) => t(enabled ? "nowOn" : "nowOff"),
      refresh: [AUTOMATION, RUNS],
      onDone: () => setAsking(false),
    },
  );
  const label = `switch-${rule.id}`;
  return (
    <span className="rule-switch">
      <span className="muted" id={label}>
        <span className="sr-only">{rule.name}: </span>
        {t(rule.enabled ? "on" : "off")}
      </span>
      <Toggle
        labelledBy={label}
        checked={rule.enabled}
        onChange={(on) => {
          if (!on) void flip.run(false);
          else if (rule.steps.length) setAsking(true);
          else notify(t("noSteps"), "error");
        }}
      />
      {asking ? (
        <Modal title={t("onQuestion")} onClose={() => setAsking(false)}>
          <div className="ui-form">
            <p className="rule-sentence">
              <Sentence shape={rule} names={names} />
            </p>
            <p className="muted" style={{ margin: 0 }}>
              {t("onBody")} {t(writesToClients(rule) ? "onSends" : "onSilent")}
            </p>
            <div className="ui-actions" data-align="end">
              <button type="button" className="shell-btn" onClick={() => setAsking(false)}>
                {c("cancel")}
              </button>
              <button
                type="button"
                className="shell-btn"
                data-variant="primary"
                disabled={flip.busy}
                onClick={() => void flip.run(true)}
              >
                {t("switchOn")}
              </button>
            </div>
          </div>
        </Modal>
      ) : null}
    </span>
  );
}

export function RuleList({ view }: { view: AutomationView }) {
  const t = useT("automation");
  const format = useFormat();
  const router = useRouter();
  const add = useSave(
    (key: StarterKey) => request<{ id: string }>("/api/automation/starters", { method: "POST", body: { key } }),
    {
      done: t("starterAdded"),
      refresh: [AUTOMATION],
      onDone: ({ id }) => router.push(`/settings/automation?rule=${id}`),
    },
  );
  return (
    <>
      <Card>
        {view.rules.length ? (
          <ul className="rule-list">
            {view.rules.map((rule) => (
              <li key={rule.id}>
                <div>
                  <Link className="link" href={`/settings/automation?rule=${rule.id}`}>
                    {rule.name}
                  </Link>
                  <p>
                    <Sentence shape={rule} names={view.names} />
                  </p>
                  <p className="muted">
                    {rule.stopped ? <StatusPill tone="danger">{t("stoppedPill")}</StatusPill> : null}
                    {rule.runsWeek ? (
                      <Link className="link" href={`/settings/automation?tab=runs&rule=${rule.id}`}>
                        {t("runsWeek", { count: rule.runsWeek })}
                      </Link>
                    ) : (
                      <span>{t("noRunsWeek")}</span>
                    )}
                    {rule.waiting ? <span>{t("waitingRuns", { count: rule.waiting })}</span> : null}
                  </p>
                </div>
                <RuleSwitch rule={rule} names={view.names} />
              </li>
            ))}
          </ul>
        ) : (
          <div className="ui-card-body">
            <strong>{t("empty")}</strong>
            <p className="muted" style={{ margin: "4px 0 0" }}>
              {t("emptyBody")}
            </p>
          </div>
        )}
      </Card>
      {view.starters.length ? (
        <Card>
          <CardHeader>{t("starters")}</CardHeader>
          <p className="muted rule-list-note">{t("startersBody")}</p>
          <ul className="rule-list">
            {view.starters.map(({ key, shape }) => (
              <li key={key}>
                <div>
                  <strong id={`starter-${key}`}>{t(`starter_${key}`)}</strong>
                  <p>
                    <Sentence shape={shape} names={view.names} />
                  </p>
                </div>
                <button
                  type="button"
                  className="shell-btn"
                  data-size="sm"
                  aria-describedby={`starter-${key}`}
                  disabled={add.busy}
                  onClick={() => void add.run(key)}
                >
                  {t("starterUse")}
                </button>
              </li>
            ))}
          </ul>
        </Card>
      ) : null}
      <p className="muted" style={{ margin: 0 }}>
        {t("limits", { record: format.number(view.limits.record), rule: format.number(view.limits.rule) })}
      </p>
    </>
  );
}
