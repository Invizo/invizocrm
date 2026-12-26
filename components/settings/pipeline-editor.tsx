"use client";

import Link from "next/link";
import { useState } from "react";
import { X } from "lucide-react";
import { Card } from "@/components/invizo/ui/card";
import { CardHeader } from "@/components/invizo/ui/card-header";
import { SelectField, TextField } from "@/components/invizo/ui/field";
import { Modal } from "@/components/invizo/ui/modal";
import { PageHeader } from "@/components/invizo/ui/page-header";
import { RowMenu } from "@/components/invizo/ui/row-menu";
import { DialogActions } from "@/components/settings/dialog-actions";
import type { PipelineRow } from "@/lib/deals/pipelines";
import { OUTCOMES } from "@/lib/deals/words";
import { request } from "@/lib/http/client";
import { useSave } from "@/lib/http/use-save";
import { useT } from "@/lib/i18n/client";

type Outcome = (typeof OUTCOMES)[number];
type StageForm = { key: number; id?: string; name: string; outcome: Outcome; probability: string; stuck: string };
type StepForm = { key: number; name: string; days: string; personId: string };
type InUse = { id: string; name: string; outcome: Outcome; deals: number };

/** An empty field is sent as it is, so the server says what is missing. */
const numberOf = (text: string): number | null => (text.trim() === "" ? null : Number(text));

export function PipelineEditor({ initial, people }: { initial: PipelineRow; people: { id: string; name: string }[] }) {
  const t = useT("deals");
  const c = useT("common");
  const [name, setName] = useState(initial.name);
  const [stages, setStages] = useState(() => stageForms(initial));
  const [steps, setSteps] = useState(() =>
    initial.checklist.map((step, key): StepForm => ({
      key,
      name: step.name,
      days: String(step.days),
      personId: step.personId ?? "",
    })),
  );
  const [nextKey, setNextKey] = useState(1000);
  const save = useSave(
    (moves: Record<string, string>) =>
      request<PipelineRow>(`/api/pipelines/${initial.id}`, {
        method: "PUT",
        body: {
          name,
          stages: stages.map((stage) => ({
            id: stage.id,
            name: stage.name,
            outcome: stage.outcome,
            probability: stage.outcome === "OPEN" ? numberOf(stage.probability) : stage.outcome === "WON" ? 100 : 0,
            stuckAfterDays: stage.outcome === "OPEN" ? numberOf(stage.stuck) : null,
          })),
          checklist: steps.map((step) => ({ name: step.name, days: numberOf(step.days), personId: step.personId || null })),
          moves,
        },
      }),
    {
      quiet: true,
      done: t("pipelineSaved"),
      refresh: [["pipelines"], ["board"], ["records", "deals"], ["record", "deals"]],
      // The new stages have ids now.
      onDone: (saved) => setStages(stageForms(saved)),
    },
  );
  const inUse = save.error?.code === "stage_in_use" ? (save.error.details as { stages: InUse[] }).stages : null;
  const addKey = () => {
    setNextKey(nextKey + 1);
    return nextKey;
  };
  const changeStage = (key: number, next: Partial<StageForm>) =>
    setStages(stages.map((stage) => (stage.key === key ? { ...stage, ...next } : stage)));
  const changeStep = (key: number, next: Partial<StepForm>) =>
    setSteps(steps.map((step) => (step.key === key ? { ...step, ...next } : step)));
  const moveStage = (index: number, by: 1 | -1) => {
    const next = [...stages];
    [next[index], next[index + by]] = [next[index + by], next[index]];
    setStages(next);
  };
  const problem = (path: string) => save.fields[path];
  return (
    <>
      <form
        style={{ display: "contents" }}
        noValidate
        onSubmit={(event) => {
          event.preventDefault();
          void save.run({});
        }}
      >
        <p>
          <Link className="link back-link" href="/settings/pipelines">
            {t("pipelineBack")}
          </Link>
        </p>
        <PageHeader title={initial.name} subtitle={initial.archived ? t("pipelineArchived") : undefined} />
        <Card>
          <div className="ui-card-body ui-form">
            <TextField label={t("pipelineName")} value={name} maxLength={60} onChange={setName} error={problem("name")} />
          </div>
        </Card>
        <Card>
          <CardHeader>{t("stagesTitle")}</CardHeader>
          <div className="ui-card-body ui-form">
            <p className="ui-hint">{t("stagesBody")}</p>
            <table className="edit-table" data-kind="stages">
              <thead>
                <tr>
                  <th>{t("stageName")}</th>
                  <th>{t("stageKind")}</th>
                  <th>{t("stageProbability")}</th>
                  <th>{t("stageStuck")}</th>
                  <th>
                    <span className="sr-only">{c("moreActions")}</span>
                  </th>
                </tr>
              </thead>
              <tbody>
                {stages.map((stage, index) => (
                  <tr key={stage.key}>
                    <td data-label={t("stageName")}>
                      <Cell label={t("stageName")} value={stage.name} error={problem(`stages.${index}.name`)}>
                        {(ids) => (
                          <input
                            {...ids}
                            value={stage.name}
                            maxLength={60}
                            onChange={(event) => changeStage(stage.key, { name: event.target.value })}
                          />
                        )}
                      </Cell>
                    </td>
                    <td data-label={t("stageKind")}>
                      <Cell label={t("stageKind")} value={stage.name}>
                        {(ids) => (
                          <select
                            {...ids}
                            value={stage.outcome}
                            onChange={(event) => changeStage(stage.key, { outcome: event.target.value as Outcome })}
                          >
                            {OUTCOMES.map((outcome) => (
                              <option key={outcome} value={outcome}>
                                {t(`stageKind_${outcome}`)}
                              </option>
                            ))}
                          </select>
                        )}
                      </Cell>
                    </td>
                    <td data-label={t("stageProbability")}>
                      {stage.outcome === "OPEN" ? (
                        <Cell label={t("stageProbability")} value={stage.name} error={problem(`stages.${index}.probability`)}>
                          {(ids) => (
                            <input
                              {...ids}
                              type="number"
                              inputMode="numeric"
                              min={0}
                              max={100}
                              value={stage.probability}
                              onChange={(event) => changeStage(stage.key, { probability: event.target.value })}
                            />
                          )}
                        </Cell>
                      ) : (
                        <span className="edit-fixed num">{stage.outcome === "WON" ? 100 : 0}</span>
                      )}
                    </td>
                    <td data-label={t("stageStuck")}>
                      {stage.outcome === "OPEN" ? (
                        <Cell label={t("stageStuck")} value={stage.name} error={problem(`stages.${index}.stuckAfterDays`)}>
                          {(ids) => (
                            <input
                              {...ids}
                              type="number"
                              inputMode="numeric"
                              min={1}
                              max={3650}
                              placeholder={t("stageNever")}
                              value={stage.stuck}
                              onChange={(event) => changeStage(stage.key, { stuck: event.target.value })}
                            />
                          )}
                        </Cell>
                      ) : (
                        <span className="edit-fixed">{t("stageNever")}</span>
                      )}
                    </td>
                    <td data-actions>
                      <RowMenu
                        label={t("stageMenu", { name: stage.name || t("stageNew") })}
                        actions={[
                          ...(index > 0 ? [{ label: t("stageMenu_up"), onSelect: () => moveStage(index, -1) }] : []),
                          ...(index < stages.length - 1
                            ? [{ label: t("stageMenu_down"), onSelect: () => moveStage(index, 1) }]
                            : []),
                          {
                            label: t("stageMenu_remove"),
                            danger: true,
                            onSelect: () => setStages(stages.filter((other) => other.key !== stage.key)),
                          },
                        ]}
                      />
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
            {problem("stages") ? (
              <p role="alert" className="ui-error">
                {problem("stages")}
              </p>
            ) : null}
            <div>
              <button
                type="button"
                className="shell-btn"
                onClick={() => {
                  // Before the closing stages, where a new step of the work belongs.
                  const closing = stages.findIndex((stage) => stage.outcome !== "OPEN");
                  const at = closing < 0 ? stages.length : closing;
                  const fresh: StageForm = { key: addKey(), name: "", outcome: "OPEN", probability: "50", stuck: "14" };
                  setStages([...stages.slice(0, at), fresh, ...stages.slice(at)]);
                }}
              >
                {t("stageAdd")}
              </button>
            </div>
          </div>
        </Card>
        <Card>
          <CardHeader>{t("stepsTitle")}</CardHeader>
          <div className="ui-card-body ui-form">
            <p className="ui-hint">{t("stepsBody")}</p>
            {steps.length ? (
              <table className="edit-table" data-kind="steps">
                <thead>
                  <tr>
                    <th>{t("stepName")}</th>
                    <th>{t("stepDays")}</th>
                    <th>{t("stepPerson")}</th>
                    <th>
                      <span className="sr-only">{c("moreActions")}</span>
                    </th>
                  </tr>
                </thead>
                <tbody>
                  {steps.map((step, index) => (
                    <tr key={step.key}>
                      <td data-label={t("stepName")}>
                        <Cell label={t("stepName")} value={step.name} error={problem(`checklist.${index}.name`)}>
                          {(ids) => (
                            <input
                              {...ids}
                              value={step.name}
                              maxLength={200}
                              onChange={(event) => changeStep(step.key, { name: event.target.value })}
                            />
                          )}
                        </Cell>
                      </td>
                      <td data-label={t("stepDays")}>
                        <Cell label={t("stepDays")} value={step.name} error={problem(`checklist.${index}.days`)}>
                          {(ids) => (
                            <input
                              {...ids}
                              type="number"
                              inputMode="numeric"
                              min={1}
                              max={3650}
                              value={step.days}
                              onChange={(event) => changeStep(step.key, { days: event.target.value })}
                            />
                          )}
                        </Cell>
                      </td>
                      <td data-label={t("stepPerson")}>
                        <Cell label={t("stepPerson")} value={step.name}>
                          {(ids) => (
                            <select
                              {...ids}
                              value={step.personId}
                              onChange={(event) => changeStep(step.key, { personId: event.target.value })}
                            >
                              <option value="">{t("stepAgent")}</option>
                              {people.map((person) => (
                                <option key={person.id} value={person.id}>
                                  {person.name}
                                </option>
                              ))}
                            </select>
                          )}
                        </Cell>
                      </td>
                      <td data-actions>
                        <button
                          type="button"
                          className="shell-icon-btn"
                          data-variant="ghost"
                          aria-label={t("removeNamed", { name: step.name || t("stageNew") })}
                          onClick={() => setSteps(steps.filter((other) => other.key !== step.key))}
                        >
                          <X size={18} strokeWidth={1.75} aria-hidden />
                        </button>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            ) : (
              <p>{t("stepNone")}</p>
            )}
            <div>
              <button
                type="button"
                className="shell-btn"
                onClick={() => setSteps([...steps, { key: addKey(), name: "", days: "7", personId: "" }])}
              >
                {t("stepAdd")}
              </button>
            </div>
          </div>
        </Card>
        {save.error && !Object.keys(save.fields).length && !inUse ? (
          <p role="alert" className="ui-error">
            {save.error.message}
          </p>
        ) : null}
        <div className="ui-actions">
          <button type="submit" className="shell-btn" data-variant="primary" disabled={save.busy}>
            {c("save")}
          </button>
        </div>
      </form>
      {inUse ? <MoveDeals used={inUse} stages={stages} onClose={save.clear} onChoose={(moves) => void save.run(moves)} /> : null}
    </>
  );
}

const stageForms = (pipeline: PipelineRow): StageForm[] =>
  pipeline.stages.map((stage, key) => ({
    ...{ key, id: stage.id, name: stage.name, outcome: stage.outcome },
    probability: String(stage.probability),
    stuck: stage.stuckAfterDays === null ? "" : String(stage.stuckAfterDays),
  }));

/** A control in a table cell: named after its column and row, with its own error under it. */
function Cell({
  label,
  value,
  error,
  children,
}: {
  label: string;
  /** The name of the row. */
  value: string;
  error?: string;
  children: (ids: { className: string; "aria-label": string; "aria-invalid": true | undefined }) => React.ReactNode;
}) {
  return (
    <>
      {children({
        className: "ui-input",
        "aria-label": value ? `${label}: ${value}` : label,
        "aria-invalid": error ? true : undefined,
      })}
      {error ? (
        <p role="alert" className="ui-error">
          {error}
        </p>
      ) : null}
    </>
  );
}

/** Asked when a removed stage still has deals: they need a stage before it can go. */
function MoveDeals({
  used,
  stages,
  onClose,
  onChoose,
}: {
  used: InUse[];
  stages: StageForm[];
  onClose: () => void;
  onChoose: (moves: Record<string, string>) => void;
}) {
  const t = useT("deals");
  const choices = (stage: InUse) => stages.filter((other) => other.id && other.outcome === stage.outcome);
  const [moves, setMoves] = useState<Record<string, string>>(() =>
    Object.fromEntries(used.map((stage) => [stage.id, choices(stage)[0]?.id ?? ""])),
  );
  return (
    <Modal title={t("stageMoveTitle")} onClose={onClose}>
      <form
        className="ui-form"
        onSubmit={(event) => {
          event.preventDefault();
          event.stopPropagation();
          onChoose(moves);
        }}
      >
        <p>{t("stageMoveBody")}</p>
        {used.map((stage) =>
          choices(stage).length ? (
            <SelectField
              key={stage.id}
              label={t("stageMoveOf", { count: stage.deals, name: stage.name })}
              value={moves[stage.id]}
              onChange={(target) => setMoves({ ...moves, [stage.id]: target })}
              options={choices(stage).map((other) => ({ value: other.id!, label: other.name }))}
            />
          ) : (
            <p key={stage.id} role="alert" className="ui-error">
              {t("stageMoveNone", { name: stage.name })}
            </p>
          ),
        )}
        <DialogActions onClose={onClose} label={t("stageMoveSave")} disabled={used.some((stage) => !choices(stage).length)} />
      </form>
    </Modal>
  );
}
