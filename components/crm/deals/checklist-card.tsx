"use client";

import { useQuery } from "@tanstack/react-query";
import { useState } from "react";
import { momentFrom, partsOf } from "@/components/crm/calendar/shared";
import { DEAL_KEYS } from "@/components/crm/deals/shared";
import { useColleagues } from "@/components/crm/records/shared";
import { useNow } from "@/components/crm/use-now";
import { useFormat, useOffers, useWorkspace } from "@/components/invizo/layout/workspace-context";
import { Card } from "@/components/invizo/ui/card";
import { CardHeader } from "@/components/invizo/ui/card-header";
import { SelectField, TextField } from "@/components/invizo/ui/field";
import { LoadError } from "@/components/invizo/ui/load-error";
import { Modal } from "@/components/invizo/ui/modal";
import { RowMenu } from "@/components/invizo/ui/row-menu";
import { DialogActions } from "@/components/settings/dialog-actions";
import type { Checklist, StepView } from "@/lib/deals/checklist";
import { request } from "@/lib/http/client";
import { useSave } from "@/lib/http/use-save";
import { useT } from "@/lib/i18n/client";

const REFRESH = [...DEAL_KEYS, ["tasks"]];

/** The steps between an accepted offer and the keys, with their dates and the people who do them. */
export function ChecklistCard({ dealId, open }: { dealId: string; open: boolean }) {
  const t = useT("deals");
  const c = useT("common");
  const format = useFormat();
  const now = useNow();
  const colleagues = useColleagues();
  const [changing, setChanging] = useState<StepView | null>(null);
  const path = `/api/deals/${dealId}/checklist`;
  const list = useQuery({ queryKey: ["deal", dealId, "checklist"], queryFn: () => request<Checklist>(path) });
  const start = useSave(() => request(path, { method: "POST" }), { done: t("checklistStarted"), refresh: REFRESH });
  const tick = useSave(
    ({ id, done }: { id: string; done: boolean }) => request(`${path}/${id}`, { method: "PATCH", body: { done } }),
    { refresh: REFRESH },
  );
  const { steps = [], mayEdit = false } = list.data ?? {};
  // Without steps the card only explains itself, and only while the deal can still get them.
  if (list.data && !steps.length && !open) return null;
  return (
    <Card>
      <CardHeader
        actions={
          steps.length ? (
            <span className="muted num">
              {t("checklistDone", { done: steps.filter((step) => step.doneAt).length, all: steps.length })}
            </span>
          ) : mayEdit ? (
            <button type="button" className="shell-btn" data-size="sm" disabled={start.busy} onClick={() => void start.run()}>
              {t("checklistStart")}
            </button>
          ) : null
        }
      >
        {t("checklist")}
      </CardHeader>
      {list.isError && !list.data ? (
        <LoadError message={c("loadFailed", { what: t("checklist") })} onRetry={() => void list.refetch()} />
      ) : !list.data ? (
        <p role="status" className="crm-pad">
          {c("loading")}
        </p>
      ) : steps.length ? (
        <ul className="ui-rows">
          {steps.map((step) => {
            const late = !step.doneAt && step.dueAt !== null && Date.parse(step.dueAt) < now;
            return (
              <li key={step.id} className="task-row">
                <label className="ui-check task-check">
                  <input
                    type="checkbox"
                    checked={step.doneAt !== null}
                    disabled={!mayEdit || tick.busy}
                    aria-label={t("stepTick", { name: step.name })}
                    onChange={(event) => void tick.run({ id: step.id, done: event.target.checked })}
                  />
                </label>
                <div className="task-text">
                  <strong>{step.name}</strong>
                  <span className="task-facts">
                    {step.doneAt || step.dueAt ? (
                      <span className={late ? "task-late" : "muted"}>
                        {t(step.doneAt ? "stepDoneAt" : late ? "stepLate" : "stepDue", {
                          time: format.day(step.doneAt ?? step.dueAt!),
                        })}
                      </span>
                    ) : null}
                    <span className="muted">
                      {colleagues.data?.people.find((person) => person.id === step.assignedToId)?.name}
                    </span>
                  </span>
                </div>
                {mayEdit ? (
                  <RowMenu
                    label={`${c("moreActions")}: ${step.name}`}
                    actions={[{ label: t("stepChange"), onSelect: () => setChanging(step) }]}
                  />
                ) : null}
              </li>
            );
          })}
        </ul>
      ) : (
        <p className="muted crm-pad">{t("checklistNone")}</p>
      )}
      {changing ? <StepDialog path={`${path}/${changing.id}`} step={changing} onClose={() => setChanging(null)} /> : null}
    </Card>
  );
}

function StepDialog({ path, step, onClose }: { path: string; step: StepView; onClose: () => void }) {
  const t = useT("deals");
  const { timeZone } = useWorkspace();
  const offers = useOffers();
  const colleagues = useColleagues();
  const due = step.dueAt ? partsOf(new Date(step.dueAt), timeZone) : { day: "", time: "17:00" };
  const [day, setDay] = useState<string>(due.day);
  const [time, setTime] = useState(due.time);
  const [person, setPerson] = useState(step.assignedToId ?? "");
  const save = useSave(
    () =>
      request(path, {
        method: "PATCH",
        body: {
          dueAt: momentFrom(day, time || "17:00", timeZone)?.toISOString() ?? "",
          ...(person && person !== step.assignedToId && { assignedToId: person }),
        },
      }),
    { quiet: true, done: t("stepSaved"), refresh: REFRESH, onDone: onClose },
  );
  return (
    <Modal title={step.name} onClose={onClose}>
      <form
        className="ui-form"
        noValidate
        onSubmit={(event) => {
          event.preventDefault();
          void save.run();
        }}
      >
        <div className="ui-form-row">
          <TextField label={t("stepDay")} type="date" value={day} onChange={setDay} error={save.fields.dueAt} />
          <TextField label={t("stepTime")} type="time" step={300} value={time} onChange={setTime} />
        </div>
        {offers("assign") ? (
          <SelectField
            label={t("stepPersonOf")}
            value={person}
            onChange={setPerson}
            options={(colleagues.data?.people ?? [])
              .filter((entry) => entry.assignable || entry.id === step.assignedToId)
              .map((entry) => ({ value: entry.id, label: entry.name }))}
          />
        ) : null}
        {save.error && !Object.keys(save.fields).length ? (
          <p className="ui-error" role="alert">
            {save.error.message}
          </p>
        ) : null}
        <DialogActions onClose={onClose} disabled={save.busy} />
      </form>
    </Modal>
  );
}
