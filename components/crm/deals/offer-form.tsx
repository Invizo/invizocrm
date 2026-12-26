"use client";

import { useState } from "react";
import { momentFrom, partsOf } from "@/components/crm/calendar/shared";
import { DEAL_KEYS } from "@/components/crm/deals/shared";
import { LinkPicker, type Linked } from "@/components/crm/records/link-picker";
import { useNow } from "@/components/crm/use-now";
import { useFormat, useWorkspace } from "@/components/invizo/layout/workspace-context";
import { Field, SelectField, TextField } from "@/components/invizo/ui/field";
import { Modal } from "@/components/invizo/ui/modal";
import { DialogActions } from "@/components/settings/dialog-actions";
import { localTime } from "@/lib/calendar/time";
import type { DealDetail } from "@/lib/deals/deals";
import type { OfferView } from "@/lib/deals/offers";
import { SIDES } from "@/lib/deals/words";
import { request } from "@/lib/http/client";
import { useSave } from "@/lib/http/use-save";
import { useT } from "@/lib/i18n/client";
import type { RecordView } from "@/lib/records/engine";

export type OfferTask = { kind: "new" } | { kind: "counter" | "edit" | "deadline"; offer: OfferView };

/** Records an offer or its answer, changes a draft, or moves the end date of an offer that was sent. */
export function OfferForm({
  task,
  deal,
  detail,
  onClose,
}: {
  task: OfferTask;
  deal: RecordView;
  detail: DealDetail | undefined;
  onClose: () => void;
}) {
  const t = useT("deals");
  const r = useT("records");
  const format = useFormat();
  const { timeZone } = useWorkspace();
  const now = useNow();
  const { kind } = task;
  const offer = "offer" in task ? task.offer : null;
  const kept = kind === "edit" || kind === "deadline" ? offer : null;
  const rent = detail?.property?.purpose === "RENT";
  const buyer = detail?.contacts.find((person) => ["buyer", "tenant"].includes(person.part));
  const ends = kept?.expiresAt ? partsOf(new Date(kept.expiresAt), timeZone) : { day: "", time: "17:00" };
  const [amount, setAmount] = useState(kept?.amount ?? "");
  const [side, setSide] = useState(kept?.side ?? "buyer");
  const [contact, setContact] = useState<Linked[]>(
    kept ? (kept.contact ? [kept.contact] : []) : buyer ? [{ id: buyer.contactId, name: buyer.name }] : [],
  );
  const [offeredOn, setOfferedOn] = useState(kept?.offeredOn.slice(0, 10) ?? localTime(new Date(now), timeZone).day);
  const [day, setDay] = useState<string>(ends.day);
  const [time, setTime] = useState(ends.time);
  const [conditions, setConditions] = useState(kept?.conditions ?? "");
  const [draft, setDraft] = useState(false);
  const answers = kind === "counter" || Boolean(kept?.answersId);
  const save = useSave(
    () => {
      const expiresAt = momentFrom(day, time || "17:00", timeZone)?.toISOString() ?? null;
      if (kind === "deadline") return request(`/api/offers/${offer!.id}`, { method: "PATCH", body: { expiresAt } });
      const body = {
        ...{ amount, expiresAt, offeredOn, conditions: conditions || null },
        ...(!answers && { side, contactId: contact[0]?.id ?? null }),
      };
      if (kind === "edit") return request(`/api/offers/${offer!.id}`, { method: "PATCH", body });
      return request(`/api/deals/${deal.id}/offers`, {
        body: { ...body, draft, ...(kind === "counter" && { answersId: offer!.id }) },
      });
    },
    {
      quiet: true,
      done: t(kept ? "offerSaved" : "offerAdded"),
      refresh: [...DEAL_KEYS, ["offers"]],
      onDone: onClose,
    },
  );
  const currency = offer?.currency ?? deal.currency ?? "";
  const title =
    kind === "new"
      ? t("offerAdd")
      : kind === "counter"
        ? t("counterTitle", { amount: format.money(offer!.amount, offer!.currency) })
        : t(kind === "edit" ? "offerEditTitle" : "deadlineTitle");
  const until = (
    <div className="ui-form-row">
      <TextField label={t("expiresDay")} optional type="date" value={day} onChange={setDay} error={save.fields.expiresAt} />
      <TextField label={t("expiresTime")} type="time" step={300} value={time} onChange={setTime} disabled={!day} />
    </div>
  );
  return (
    <Modal title={title} onClose={onClose}>
      <form
        className="ui-form"
        noValidate
        onSubmit={(event) => {
          event.preventDefault();
          void save.run();
        }}
      >
        {kind === "deadline" ? (
          until
        ) : (
          <>
            <div className="ui-form-row">
              <TextField
                label={r("withUnit", { label: t("offerAmount"), unit: currency })}
                inputMode="decimal"
                autoComplete="off"
                value={amount}
                onChange={setAmount}
                error={save.fields.amount}
              />
              <TextField
                label={t("offeredOn")}
                type="date"
                value={offeredOn}
                onChange={setOfferedOn}
                error={save.fields.offeredOn}
              />
            </div>
            {answers ? null : (
              <>
                <SelectField
                  label={t("offerSide")}
                  value={side}
                  onChange={setSide}
                  options={SIDES.map((value) => ({
                    value,
                    label: t(`offerSide_${rent ? (value === "buyer" ? "tenant" : "landlord") : value}`),
                  }))}
                />
                <LinkPicker
                  label={t(rent ? "offerContact_tenant" : "offerContact")}
                  slug="contacts"
                  single
                  optional
                  value={contact}
                  onChange={setContact}
                  error={save.fields.contactId}
                />
              </>
            )}
            {until}
            <Field label={t("conditions")} optional error={save.fields.conditions}>
              {(ids) => (
                <textarea
                  {...ids}
                  className="ui-input"
                  value={conditions}
                  onChange={(event) => setConditions(event.target.value)}
                />
              )}
            </Field>
            {kept ? null : (
              <label className="ui-check">
                <input type="checkbox" checked={draft} onChange={(event) => setDraft(event.target.checked)} />
                {t("offerDraft")}
              </label>
            )}
          </>
        )}
        {save.error && !Object.keys(save.fields).length ? (
          <p className="ui-error" role="alert">
            {save.error.message}
          </p>
        ) : null}
        <DialogActions onClose={onClose} label={kind === "counter" ? t("counterSave") : undefined} disabled={save.busy} />
      </form>
    </Modal>
  );
}
