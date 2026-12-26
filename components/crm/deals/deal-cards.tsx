"use client";

import Link from "next/link";
import { useState } from "react";
import { AddressPlate } from "@/components/crm/address-plate";
import { ClosingDialog, type ClosingStage } from "@/components/crm/deals/closing-dialog";
import { PeopleEditor, type DealPerson } from "@/components/crm/deals/people-editor";
import { DEAL_KEYS, StageTime, useDay, useDealDetail, usePipelines } from "@/components/crm/deals/shared";
import { statusTone } from "@/components/crm/records/shared";
import { useFormat } from "@/components/invizo/layout/workspace-context";
import { Card } from "@/components/invizo/ui/card";
import { CardHeader } from "@/components/invizo/ui/card-header";
import { LoadError } from "@/components/invizo/ui/load-error";
import { Modal } from "@/components/invizo/ui/modal";
import { RowMenu } from "@/components/invizo/ui/row-menu";
import { DialogActions } from "@/components/settings/dialog-actions";
import { PARTS } from "@/lib/deals/words";
import { request } from "@/lib/http/client";
import { useSave } from "@/lib/http/use-save";
import { useT } from "@/lib/i18n/client";
import type { RecordView } from "@/lib/records/engine";

/** The property, where the deal stands and the way on from there. */
export function StageCard({ deal, mayPrice }: { deal: RecordView; mayPrice: boolean }) {
  const t = useT("deals");
  const r = useT("records");
  const c = useT("common");
  const format = useFormat();
  const dayOf = useDay();
  const detail = useDealDetail(deal.id);
  const pipelines = usePipelines();
  const [closing, setClosing] = useState<ClosingStage | null>(null);
  const move = useSave((stage: ClosingStage) => request(`/api/deals/${deal.id}/move`, { body: { stageId: stage.id } }), {
    done: (_, stage) => t("moved", { name: deal.name, stage: stage.name }),
    refresh: DEAL_KEYS,
  });
  const now = deal.stage!;
  const stages = pipelines.data?.pipelines.find((pipeline) => pipeline.id === now.pipelineId)?.stages ?? [];
  const next = now.outcome === "OPEN" ? stages[stages.findIndex((stage) => stage.id === now.id) + 1] : undefined;
  const go = (stage: ClosingStage) => (stage.outcome === "OPEN" ? void move.run(stage) : setClosing(stage));
  const property = detail.data?.property;
  const { finalPrice, closedOn, lostReason } = deal.values;
  return (
    <Card>
      <CardHeader
        actions={
          deal.can.edit ? (
            <>
              {next ? (
                <button
                  type="button"
                  className="shell-btn"
                  data-size="sm"
                  data-variant="primary"
                  disabled={move.busy}
                  onClick={() => go(next)}
                >
                  {t("moveTo", { stage: next.name })}
                </button>
              ) : now.outcome !== "OPEN" ? (
                <button type="button" className="shell-btn" data-size="sm" onClick={() => setClosing(now)}>
                  {t("changeClosing")}
                </button>
              ) : null}
              <RowMenu
                label={t("otherStages")}
                actions={stages
                  .filter((stage) => stage.id !== now.id && stage.id !== next?.id)
                  .map((stage) => ({ label: t("moveTo", { stage: stage.name }), onSelect: () => go(stage) }))}
              />
            </>
          ) : null
        }
      >
        {t("stageTitle")}
      </CardHeader>
      <div className="crm-pad deal-now">
        {property ? (
          <AddressPlate
            street={property.name}
            area={property.area ?? ""}
            status={r(`status_${property.status}` as "status_ACTIVE")}
            tone={statusTone(property.status)}
            price={property.price ? format.price(property.price, property.currency, property.purpose) : t("noValue")}
            photo={property.photo}
            noPhoto={c("noPhoto")}
            href={`/properties/${property.id}`}
          />
        ) : detail.data ? (
          <p className="muted">{t(detail.data.hiddenProperty ? "propertyHidden" : "propertyNone")}</p>
        ) : null}
        <div className="stage-cell">
          <strong>{detail.data ? `${detail.data.pipeline.name}, ${now.name}` : now.name}</strong>
          {now.outcome === "OPEN" ? (
            <StageTime stage={now} />
          ) : (
            <span className="muted">
              {[
                finalPrice && mayPrice ? t("closedFor", { price: format.money(String(finalPrice), deal.currency) }) : null,
                lostReason ? t("lostBecause", { reason: String(lostReason) }) : null,
                closedOn ? t("closedOnDay", { day: dayOf(String(closedOn)) }) : null,
              ]
                .filter(Boolean)
                .join(". ")}
            </span>
          )}
        </div>
      </div>
      {closing ? <ClosingDialog deal={deal} stage={closing} onClose={() => setClosing(null)} /> : null}
    </Card>
  );
}

/** Everyone in the deal, with what they are in it and how to reach them. */
export function PeopleCard({ deal }: { deal: RecordView }) {
  const t = useT("deals");
  const c = useT("common");
  const detail = useDealDetail(deal.id);
  const [editing, setEditing] = useState(false);
  const people = detail.data?.contacts;
  return (
    <Card>
      <CardHeader
        actions={
          deal.can.edit && people ? (
            <button type="button" className="shell-btn" data-size="sm" onClick={() => setEditing(true)}>
              {t(people.length ? "peopleEdit" : "addPerson")}
            </button>
          ) : null
        }
      >
        {t("people")}
      </CardHeader>
      {detail.isError && !people ? (
        <LoadError message={c("loadFailed", { what: t("people") })} onRetry={() => void detail.refetch()} />
      ) : !people ? (
        <p role="status" className="crm-pad">
          {c("loading")}
        </p>
      ) : people.length ? (
        <ul className="ui-rows">
          {[...people]
            .sort((a, b) => PARTS.indexOf(a.part) - PARTS.indexOf(b.part))
            .map((person) => (
              <li key={`${person.contactId}${person.part}`} className="deal-person">
                <span className="muted">{t(`part_${person.part}`)}</span>
                <Link className="link" href={`/contacts/${person.contactId}`}>
                  {person.name}
                </Link>
                {person.phone ? (
                  <a className="link num" href={`tel:${person.phone}`}>
                    {person.phone}
                  </a>
                ) : person.email ? (
                  <a className="link" href={`mailto:${person.email}`}>
                    {person.email}
                  </a>
                ) : null}
              </li>
            ))}
        </ul>
      ) : (
        <p className="muted crm-pad">{t("peopleNone")}</p>
      )}
      {editing && people ? <PeopleDialog dealId={deal.id} people={people} onClose={() => setEditing(false)} /> : null}
    </Card>
  );
}

function PeopleDialog({ dealId, people, onClose }: { dealId: string; people: DealPerson[]; onClose: () => void }) {
  const t = useT("deals");
  const [value, setValue] = useState<DealPerson[]>(people);
  const save = useSave(
    () =>
      request(`/api/records/deals/${dealId}`, {
        method: "PATCH",
        body: { contacts: value.map(({ contactId, part }) => ({ contactId, part })) },
      }),
    { quiet: true, done: t("peopleSaved"), refresh: DEAL_KEYS, onDone: onClose },
  );
  return (
    <Modal title={t("people")} onClose={onClose}>
      <form
        className="ui-form"
        noValidate
        onSubmit={(event) => {
          event.preventDefault();
          void save.run();
        }}
      >
        <p className="ui-hint">{t("peopleHint")}</p>
        <PeopleEditor value={value} onChange={setValue} />
        {save.error ? (
          <p className="ui-error" role="alert">
            {save.error.message}
          </p>
        ) : null}
        <DialogActions onClose={onClose} disabled={save.busy} />
      </form>
    </Modal>
  );
}
