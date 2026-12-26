"use client";

import { useState } from "react";
import { DEAL_KEYS, PROPERTY_KEYS, useDealDetail, usePipelines } from "@/components/crm/deals/shared";
import { useNow } from "@/components/crm/use-now";
import { useWorkspace } from "@/components/invizo/layout/workspace-context";
import { SelectField, TextField } from "@/components/invizo/ui/field";
import { Modal } from "@/components/invizo/ui/modal";
import { DialogActions } from "@/components/settings/dialog-actions";
import { localTime } from "@/lib/calendar/time";
import { request } from "@/lib/http/client";
import { useSave } from "@/lib/http/use-save";
import { useT } from "@/lib/i18n/client";
import type { RecordView } from "@/lib/records/engine";

export type ClosingStage = { id: string; name: string; outcome: string };

/** Won asks for the price and the day, lost for the reason. */
export function ClosingDialog({ deal, stage, onClose }: { deal: RecordView; stage: ClosingStage; onClose: () => void }) {
  const t = useT("deals");
  const r = useT("records");
  const { timeZone } = useWorkspace();
  const now = useNow();
  const won = stage.outcome === "WON";
  const detail = useDealDetail(deal.id);
  const reasons = usePipelines().data?.lostReasons ?? [];
  const property = won && detail.data?.property?.mayEdit ? detail.data.property : null;
  const [finalPrice, setFinalPrice] = useState(String(deal.values.finalPrice ?? deal.values.value ?? ""));
  const [closedOn, setClosedOn] = useState(String(deal.values.closedOn ?? localTime(new Date(now), timeZone).day).slice(0, 10));
  const [lostReason, setLostReason] = useState(String(deal.values.lostReason ?? ""));
  const [updateProperty, setUpdateProperty] = useState(true);
  const save = useSave(
    () =>
      request(`/api/deals/${deal.id}/move`, {
        body: won
          ? { stageId: stage.id, finalPrice, closedOn: closedOn || null, updateProperty: Boolean(property) && updateProperty }
          : { stageId: stage.id, lostReason },
      }),
    {
      quiet: true,
      done: t("moved", { name: deal.name, stage: stage.name }),
      refresh: [...DEAL_KEYS, ...(won ? PROPERTY_KEYS : [])],
      onDone: onClose,
    },
  );
  const status = property ? r(property.purpose === "RENT" ? "status_RENTED" : "status_SOLD") : "";
  return (
    <Modal title={t(won ? "closeWon" : "closeLost", { name: deal.name })} onClose={onClose}>
      <form
        className="ui-form"
        noValidate
        onSubmit={(event) => {
          event.preventDefault();
          void save.run();
        }}
      >
        {won ? (
          <>
            <TextField
              label={r("withUnit", { label: r("finalPrice"), unit: deal.currency ?? "" })}
              inputMode="decimal"
              value={finalPrice}
              onChange={setFinalPrice}
              error={save.fields.finalPrice}
            />
            <TextField label={r("closedOn")} type="date" value={closedOn} onChange={setClosedOn} error={save.fields.closedOn} />
            {property ? (
              <label className="ui-check">
                <input type="checkbox" checked={updateProperty} onChange={(event) => setUpdateProperty(event.target.checked)} />
                {t("updateProperty", { name: property.name, status })}
              </label>
            ) : null}
          </>
        ) : (
          <SelectField
            label={r("lostReason")}
            value={lostReason}
            onChange={setLostReason}
            options={[{ value: "", label: r("choose") }, ...reasons.map((reason) => ({ value: reason, label: reason }))]}
            error={save.fields.lostReason}
          />
        )}
        {save.error && !Object.keys(save.fields).length ? (
          <p role="alert" className="ui-error">
            {save.error.message}
          </p>
        ) : null}
        <DialogActions onClose={onClose} label={t(won ? "closeWonSave" : "closeLostSave")} disabled={save.busy} />
      </form>
    </Modal>
  );
}
