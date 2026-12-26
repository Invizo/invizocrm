"use client";

import { useRouter } from "next/navigation";
import { useState } from "react";
import { useT } from "@/lib/i18n/client";
import { Card, StatusChip } from "@/components/invizo/support/layout";
import { useUnsavedChanges } from "@/components/invizo/support/layout/use-unsaved";
import type { FlowCounts } from "@/lib/support-flows/counts";
import { MAX_DEPTH, MAX_STEPS, measure, type Definition, type Step, type Trigger } from "@/lib/support-flows/definition";
import type { FlowSummary } from "@/lib/support-flows/store";
import { FlowPreview } from "./flow-preview";
import { StepList } from "./step-list";
import { askFirst } from "@/components/invizo/ui/confirm";

type Articles = { id: string; title: string }[];

const valuesOf = (trigger: Trigger) => (trigger.type === "new" ? "" : trigger.values.join(", "));
const triggerFrom = (type: Trigger["type"], text: string): Trigger =>
  type === "new"
    ? { type }
    : {
        type,
        values: text
          .split(",")
          .map((v) => v.trim())
          .filter(Boolean),
      };

const idsOf = (list: Step[]): string[] =>
  list.flatMap((step) => [step.id, ...(step.type === "buttons" ? step.options.flatMap((option) => idsOf(option.steps)) : [])]);

export function FlowEditor({
  websiteId,
  flow,
  canEdit,
  articles,
  stops,
  days,
  onClose,
}: {
  websiteId: number;
  flow: FlowSummary;
  canEdit: boolean;
  articles: Articles;
  /** Where the visitors who left it in the last `days` days stopped. */ stops: FlowCounts["stops"];
  days: number;
  onClose: () => void;
}) {
  const router = useRouter();
  const t = useT("supportAdmin");
  const [name, setName] = useState(flow.name);
  const [starts, setStarts] = useState(flow.draft.trigger.type);
  const [values, setValues] = useState(valuesOf(flow.draft.trigger));
  const [steps, setSteps] = useState(flow.draft.steps);
  const definition: Definition = { trigger: triggerFrom(starts, values), steps };
  const size = measure(steps);
  const tooBig = size.steps > MAX_STEPS;
  const shown = new Set(idsOf(steps));
  const leftHere = Object.values(stops).reduce((sum, count) => sum + count, 0);
  const leftElsewhere = Object.entries(stops).reduce((sum, [id, count]) => (shown.has(id) ? sum : sum + count), 0);
  const snapshot = JSON.stringify([name, definition]);
  const [saved, setSaved] = useState(snapshot);
  const dirty = canEdit && snapshot !== saved;
  const [busy, setBusy] = useState(false);
  const [note, setNote] = useState<{ error: boolean; text: string } | null>(null);
  const [problemId, setProblemId] = useState<string | null>(null);
  const [previewing, setPreviewing] = useState(false);
  useUnsavedChanges(dirty);

  async function request(path: string, method: string, body: Record<string, unknown>) {
    const response = await fetch(path, {
      method,
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ websiteId, ...body }),
    }).catch(() => null);
    const data = await response?.json().catch(() => ({}));
    if (!response || !response.ok) {
      setProblemId(data?.stepId ?? null);
      setNote({ error: true, text: data?.error ?? t("flowNoReach") });
      return false;
    }
    return true;
  }

  async function save(publish: boolean) {
    setBusy(true);
    setNote(null);
    setProblemId(null);
    const kept = !dirty || (await request(`/api/support/flows/${flow.id}`, "PATCH", { name, draft: definition }));
    if (kept) setSaved(snapshot);
    const published = kept && publish && (await request(`/api/support/flows/${flow.id}/publish`, "POST", {}));
    if (published) setNote({ error: false, text: t(flow.enabled ? "flowPublishedOn" : "flowPublishedOff") });
    else if (kept && !publish) setNote({ error: false, text: t("flowDraftSaved") });
    setBusy(false);
    router.refresh();
  }

  async function back() {
    if (dirty && !(await askFirst(t("flowLeaveConfirm")))) return;
    onClose();
  }

  return (
    <div className="support-tab-panel">
      <div className="support-btn-row">
        <button type="button" className="shell-btn" onClick={back}>
          {t("flowBackToAll")}
        </button>
        <StatusChip tone={!flow.published ? "off" : flow.changed || dirty ? "warn" : "ok"}>
          {t(!flow.published ? "flowStatusNotPublished" : flow.changed || dirty ? "flowStatusDiffers" : "flowStatusPublished")}
        </StatusChip>
        {flow.enabled ? null : <StatusChip>{t("flowSwitchedOff")}</StatusChip>}
      </div>
      {canEdit ? null : (
        <p role="note" className="support-readonly">
          {t("flowReadOnlyEditor")}
        </p>
      )}

      <Card title={t("flowCardStarts")} canEdit={canEdit}>
        <div className="support-pair">
          <label className="support-field">
            {t("flowName")}
            <input className="support-input" value={name} maxLength={60} onChange={(e) => setName(e.target.value)} />
          </label>
          <label className="support-field">
            {t("flowStarts")}
            <select
              className="shell-select"
              value={starts}
              onChange={(e) => {
                setStarts(e.target.value as Trigger["type"]);
                setValues("");
              }}
            >
              <option value="new">{t("flowStartNew")}</option>
              <option value="words">{t("flowStartWords")}</option>
              <option value="pages">{t("flowStartPages")}</option>
            </select>
          </label>
        </div>
        {starts === "new" ? null : (
          <label className="support-field">
            {t(starts === "words" ? "flowWordsLabel" : "flowPathsLabel")}
            <input
              className="support-input"
              value={values}
              onChange={(e) => setValues(e.target.value)}
              placeholder={t(starts === "words" ? "flowWordsPlaceholder" : "flowPathsPlaceholder")}
            />
            <span className="support-hint">{t(starts === "words" ? "flowWordsHint" : "flowPathsHint")}</span>
          </label>
        )}
        <p className="support-muted">{t("flowPriorityNote")}</p>
      </Card>

      <Card title={t("flowCardSteps")} sub={t("flowCardStepsSub")} canEdit={canEdit}>
        <p className={tooBig ? "support-field-error" : "support-muted"} role={tooBig ? "alert" : undefined}>
          {t(tooBig ? "flowSizeOver" : "flowSize", { ...size, maxSteps: MAX_STEPS, maxDepth: MAX_DEPTH })}
        </p>
        {leftHere ? (
          <p className="support-muted">
            {t("flowLeftNote", { days })} {leftElsewhere ? t("flowLeftElsewhere", { count: leftElsewhere }) : null}
          </p>
        ) : null}
        <StepList
          steps={steps}
          onChange={setSteps}
          articles={articles}
          depth={0}
          parent={null}
          problemId={problemId}
          stops={stops}
        />
      </Card>

      <Card
        title={t("flowCardPreview")}
        actions={
          <button type="button" className="shell-btn" aria-expanded={previewing} onClick={() => setPreviewing((was) => !was)}>
            {t(previewing ? "flowClosePreview" : "flowTryDraft")}
          </button>
        }
      >
        {previewing ? (
          <FlowPreview key={snapshot} definition={definition} titles={Object.fromEntries(articles.map((a) => [a.id, a.title]))} />
        ) : null}
      </Card>

      {note ? (
        <p role={note.error ? "alert" : "status"} className={note.error ? "support-error" : "support-muted"}>
          {note.text}
        </p>
      ) : null}
      {canEdit ? (
        <div className="support-savebar">
          {dirty ? <span className="support-unsaved">{t("flowUnsaved")}</span> : null}
          <button type="button" className="shell-btn" disabled={busy || !dirty} onClick={() => void save(false)}>
            {t("flowSaveDraft")}
          </button>
          <button
            type="button"
            className="shell-btn"
            data-variant="primary"
            disabled={busy || (!dirty && flow.published && !flow.changed)}
            onClick={() => void save(true)}
          >
            {t("flowPublish")}
          </button>
        </div>
      ) : null}
    </div>
  );
}
