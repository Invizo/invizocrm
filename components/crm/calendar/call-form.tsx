"use client";

import { useState } from "react";
import { momentFrom, partsOf } from "@/components/crm/calendar/shared";
import { useWorkspace } from "@/components/invizo/layout/workspace-context";
import { Field, SelectField, TextField } from "@/components/invizo/ui/field";
import { Modal } from "@/components/invizo/ui/modal";
import { DialogActions } from "@/components/settings/dialog-actions";
import { CALL_RESULTS } from "@/lib/calendar/words";
import { request } from "@/lib/http/client";
import { useSave } from "@/lib/http/use-save";
import { useT } from "@/lib/i18n/client";

/** Writes down a call someone made or took on their own phone. */
export function CallForm({
  record,
  phone,
  taskId,
  onClose,
}: {
  record: { type: string; id: string; name: string };
  phone?: string;
  taskId?: string;
  onClose: () => void;
}) {
  const t = useT("calendar");
  const { timeZone } = useWorkspace();
  const [now] = useState(() => partsOf(new Date(), timeZone));
  const [values, setValues] = useState({ direction: "out", ...now, minutes: "", result: "answered", note: "" });
  const set = (key: keyof typeof values) => (value: string) => setValues((before) => ({ ...before, [key]: value }));
  const save = useSave(
    () =>
      request("/api/calls", {
        body: {
          ...{ recordType: record.type, recordId: record.id, phone, taskId },
          ...{ direction: values.direction, result: values.result, note: values.note },
          startedAt: momentFrom(values.day, values.time, timeZone)?.toISOString() ?? "",
          minutes: values.minutes.trim() ? Number(values.minutes.replace(",", ".")) : null,
        },
      }),
    {
      quiet: true,
      done: t("callLogged"),
      refresh: [["timeline"], ["tasks"], ["today"], ["record", "leads"], ["records", "leads"]],
      onDone: onClose,
    },
  );
  return (
    <Modal title={`${t("logCall")}: ${record.name}`} onClose={onClose}>
      <form
        className="ui-form"
        noValidate
        onSubmit={(event) => {
          event.preventDefault();
          void save.run();
        }}
      >
        <div className="ui-form-row">
          <SelectField
            label={t("direction")}
            value={values.direction}
            onChange={set("direction")}
            options={(["out", "in"] as const).map((value) => ({ value, label: t(`direction_${value}`) }))}
          />
          <SelectField
            label={t("result")}
            value={values.result}
            onChange={set("result")}
            options={CALL_RESULTS.map((value) => ({ value, label: t(`result_${value}`) }))}
          />
        </div>
        <div className="cal-times">
          <TextField label={t("callDay")} type="date" value={values.day} onChange={set("day")} error={save.fields.startedAt} />
          <TextField label={t("callTime")} type="time" value={values.time} onChange={set("time")} />
          <TextField
            label={t("minutes")}
            inputMode="decimal"
            value={values.minutes}
            onChange={set("minutes")}
            error={save.fields.minutes}
          />
        </div>
        <Field label={t("callNote")} optional>
          {(ids) => (
            <textarea {...ids} className="ui-input" value={values.note} onChange={(event) => set("note")(event.target.value)} />
          )}
        </Field>
        {save.error && !Object.keys(save.fields).length ? (
          <p className="ui-error" role="alert">
            {save.error.message}
          </p>
        ) : null}
        <DialogActions onClose={onClose} disabled={save.busy} label={t("logCall")} />
      </form>
    </Modal>
  );
}
