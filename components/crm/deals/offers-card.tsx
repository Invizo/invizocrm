"use client";

import Link from "next/link";
import { useQuery } from "@tanstack/react-query";
import { useRef, useState } from "react";
import { OfferForm, type OfferTask } from "@/components/crm/deals/offer-form";
import { DEAL_KEYS, offerTone, PROPERTY_KEYS, useDay, useDealDetail } from "@/components/crm/deals/shared";
import { useFormat } from "@/components/invizo/layout/workspace-context";
import { Card } from "@/components/invizo/ui/card";
import { CardHeader } from "@/components/invizo/ui/card-header";
import { askFirst } from "@/components/invizo/ui/confirm";
import { LoadError } from "@/components/invizo/ui/load-error";
import { Modal } from "@/components/invizo/ui/modal";
import { RowMenu, type RowAction } from "@/components/invizo/ui/row-menu";
import { StatusPill } from "@/components/invizo/ui/status-pill";
import { DialogActions } from "@/components/settings/dialog-actions";
import type { DealDetail } from "@/lib/deals/deals";
import type { OfferView, OtherOffer } from "@/lib/deals/offers";
import { request } from "@/lib/http/client";
import { useSave } from "@/lib/http/use-save";
import { useT } from "@/lib/i18n/client";
import type { RecordView } from "@/lib/records/engine";

const OFFER_KEYS = [...DEAL_KEYS, ["offers"], ["tasks"]];
type Decision = "submit" | "accept" | "reject" | "withdraw";

/** Offers and their answers. A counter-offer stands under what it answers, so a negotiation reads from top to bottom. */
export function OffersCard({ deal }: { deal: RecordView }) {
  const t = useT("deals");
  const c = useT("common");
  const detail = useDealDetail(deal.id).data;
  const [task, setTask] = useState<OfferTask | null>(null);
  const [accepting, setAccepting] = useState<OfferView | null>(null);
  const [others, setOthers] = useState<OtherOffer[]>([]);
  const list = useQuery({
    queryKey: ["deal", deal.id, "offers"],
    queryFn: () => request<{ offers: OfferView[]; mayAdd: boolean }>(`/api/deals/${deal.id}/offers`),
    // A new file is checked in the background, so look again until it is done.
    refetchInterval: ({ state }) =>
      state.data?.offers.some((offer) => offer.files.some((file) => file.status === "PROCESSING")) ? 3000 : false,
  });
  const offers = list.data?.offers;
  return (
    <Card>
      <CardHeader
        actions={
          list.data?.mayAdd ? (
            <button type="button" className="shell-btn" data-size="sm" onClick={() => setTask({ kind: "new" })}>
              {t("offerAdd")}
            </button>
          ) : null
        }
      >
        {t("offers")}
      </CardHeader>
      {list.isError && !offers ? (
        <LoadError message={c("loadFailed", { what: t("offers") })} onRetry={() => void list.refetch()} />
      ) : !offers ? (
        <p role="status" className="crm-pad">
          {c("loading")}
        </p>
      ) : offers.length ? (
        chains(offers).map((chain) => (
          <ol key={chain[0].id} className="offer-chain">
            {chain.map((offer) => (
              <OfferLine
                key={offer.id}
                offer={offer}
                rent={detail?.property?.purpose === "RENT"}
                mayAdd={list.data!.mayAdd}
                mayAccept={deal.can.edit}
                onTask={setTask}
                onAccept={() => setAccepting(offer)}
              />
            ))}
          </ol>
        ))
      ) : (
        <p className="muted crm-pad">{t("offersNone")}</p>
      )}
      {task ? <OfferForm task={task} deal={deal} detail={detail} onClose={() => setTask(null)} /> : null}
      {accepting ? (
        <AcceptDialog
          offer={accepting}
          property={detail?.property ?? null}
          onClose={() => setAccepting(null)}
          onDone={(left) => {
            setAccepting(null);
            setOthers(left);
          }}
        />
      ) : null}
      {others.length ? <OthersDialog offers={others} onClose={() => setOthers([])} /> : null}
    </Card>
  );
}

/** Each first offer with its answers, in the order they were made. */
function chains(offers: OfferView[]): OfferView[][] {
  const found: OfferView[][] = [];
  for (const offer of offers) {
    const chain = offer.answersId && found.find((entry) => entry.some((other) => other.id === offer.answersId));
    if (chain) chain.push(offer);
    else found.push([offer]);
  }
  return found;
}

function useDecision(onDone?: (others: OtherOffer[]) => void) {
  const t = useT("deals");
  return useSave(
    ({ id, action, updateProperty = false }: { id: string; action: Decision; updateProperty?: boolean }) =>
      request<{ others: OtherOffer[] }>(`/api/offers/${id}/decide`, { body: { action, updateProperty } }),
    {
      quiet: Boolean(onDone),
      done: (_, { action }) => t(`offerDone_${action}`),
      refresh: [...OFFER_KEYS, ...PROPERTY_KEYS],
      onDone: ({ others }) => onDone?.(others),
    },
  );
}

function OfferLine({
  offer,
  rent,
  mayAdd,
  mayAccept,
  onTask,
  onAccept,
}: {
  offer: OfferView;
  rent: boolean;
  mayAdd: boolean;
  mayAccept: boolean;
  onTask: (task: OfferTask) => void;
  onAccept: () => void;
}) {
  const t = useT("deals");
  const c = useT("common");
  const r = useT("records");
  const format = useFormat();
  const dayOf = useDay();
  const input = useRef<HTMLInputElement>(null);
  const amount = format.money(offer.amount, offer.currency);
  const decide = useDecision();
  const remove = useSave(() => request(`/api/offers/${offer.id}`, { method: "DELETE" }), {
    done: t("offerDeleted"),
    refresh: OFFER_KEYS,
  });
  const upload = useSave(
    async (file: File) => {
      const { id, uploadUrl } = await request<{ id: string; uploadUrl: string }>(`/api/offers/${offer.id}/files`, {
        body: { name: file.name, size: file.size },
      });
      const sent = await fetch(uploadUrl, { method: "PUT", body: file }).catch(() => null);
      if (!sent?.ok) throw new Error(r("fileFailed"));
      await request(`/api/files/${id}`, { method: "POST" });
    },
    { done: r("fileAdded"), refresh: [["deal", offer.dealId, "offers"]] },
  );
  const ask = async (question: string, label: string, action: Decision) => {
    if (await askFirst(question, label)) void decide.run({ id: offer.id, action });
  };
  const { status } = offer;
  const open = status === "SUBMITTED";
  const actions: RowAction[] = offer.can.edit
    ? [
        ...(status === "DRAFT" ? [{ label: c("edit"), onSelect: () => onTask({ kind: "edit", offer }) }] : []),
        ...(open || status === "EXPIRED"
          ? [{ label: t(open ? "extendOffer" : "extendAgain"), onSelect: () => onTask({ kind: "deadline", offer }) }]
          : []),
        { label: r("fileAdd"), onSelect: () => input.current?.click() },
        ...(open
          ? [
              {
                label: t("rejectOffer"),
                danger: true,
                onSelect: () => void ask(t("rejectQuestion", { amount }), t("rejectOffer"), "reject"),
              },
            ]
          : []),
        ...(open || status === "ACCEPTED"
          ? [
              {
                label: t("withdrawOffer"),
                danger: true,
                onSelect: () => void ask(t("withdrawQuestion", { amount }), t("withdrawOffer"), "withdraw"),
              },
            ]
          : []),
        ...(offer.can.delete
          ? [
              {
                label: c("delete"),
                danger: true,
                onSelect: async () => {
                  if (await askFirst(t("deleteDraftQuestion", { amount }), c("delete"))) void remove.run();
                },
              },
            ]
          : []),
      ]
    : [];
  const side = rent ? (offer.side === "buyer" ? "tenant" : "landlord") : (offer.side as "buyer");
  return (
    <li className="offer-line" data-answer={offer.answersId ? "" : undefined}>
      <div className="offer-head">
        <strong className="num">{amount}</strong>
        <StatusPill tone={offerTone(status)}>{t(`status_${status}`)}</StatusPill>
        {actions.length ? <RowMenu label={t("offerFor", { amount })} actions={actions} /> : null}
      </div>
      <p>
        {t(`offerSide_${side}`)}
        {offer.side === "buyer" && offer.contact ? (
          <>
            {", "}
            <Link className="link" href={`/contacts/${offer.contact.id}`}>
              {offer.contact.name}
            </Link>
          </>
        ) : null}
        {`, ${dayOf(offer.offeredOn)}. `}
        <span className="muted">{offer.createdBy ? t("recordedBy", { name: offer.createdBy }) : null}</span>
      </p>
      {offer.expiresAt && ["DRAFT", "SUBMITTED", "EXPIRED"].includes(status) ? (
        <p className={status === "EXPIRED" ? "muted" : undefined}>
          {t(status === "EXPIRED" ? "expiredAt" : "expires", { time: format.dateTime(offer.expiresAt) })}
        </p>
      ) : null}
      {offer.conditions ? <p className="crm-note muted">{offer.conditions}</p> : null}
      {offer.files.length ? (
        <ul className="offer-files" aria-label={t("offerFiles", { amount })}>
          {offer.files.map((file) => (
            <li key={file.id}>
              {file.status === "READY" ? (
                <a className="link" href={`/api/files/${file.id}`} target="_blank" rel="noreferrer">
                  {file.name}
                </a>
              ) : (
                <>
                  {file.name} <span className="muted">{r(file.status === "REJECTED" ? "fileRejected" : "fileChecking")}</span>
                </>
              )}
            </li>
          ))}
        </ul>
      ) : null}
      {offer.can.edit && (open || status === "DRAFT") ? (
        <div className="ui-actions">
          {status === "DRAFT" ? (
            <button
              type="button"
              className="shell-btn"
              data-size="sm"
              disabled={decide.busy}
              onClick={() => void decide.run({ id: offer.id, action: "submit" })}
            >
              {t("submitOffer")}
            </button>
          ) : (
            <>
              {mayAccept ? (
                <button type="button" className="shell-btn" data-size="sm" data-variant="primary" onClick={onAccept}>
                  {t("acceptOffer")}
                </button>
              ) : null}
              {mayAdd ? (
                <button type="button" className="shell-btn" data-size="sm" onClick={() => onTask({ kind: "counter", offer })}>
                  {t("counterOffer")}
                </button>
              ) : null}
            </>
          )}
        </div>
      ) : null}
      <input
        ref={input}
        type="file"
        hidden
        onChange={(event) => {
          const file = event.target.files?.[0];
          event.target.value = "";
          if (file) void upload.run(file);
        }}
      />
    </li>
  );
}

function AcceptDialog({
  offer,
  property,
  onClose,
  onDone,
}: {
  offer: OfferView;
  property: DealDetail["property"];
  onClose: () => void;
  onDone: (others: OtherOffer[]) => void;
}) {
  const t = useT("deals");
  const format = useFormat();
  const [updateProperty, setUpdate] = useState(true);
  const decide = useDecision(onDone);
  const asks = property?.mayEdit && property.status !== "UNDER_OFFER";
  return (
    <Modal title={t("acceptTitle", { amount: format.money(offer.amount, offer.currency) })} onClose={onClose}>
      <form
        className="ui-form"
        onSubmit={(event) => {
          event.preventDefault();
          void decide.run({ id: offer.id, action: "accept", updateProperty: Boolean(asks) && updateProperty });
        }}
      >
        <p>{t("acceptBody")}</p>
        {asks ? (
          <label className="ui-check">
            <input type="checkbox" checked={updateProperty} onChange={(event) => setUpdate(event.target.checked)} />
            {t("acceptProperty", { name: property.name })}
          </label>
        ) : null}
        {decide.error ? (
          <p className="ui-error" role="alert">
            {decide.error.message}
          </p>
        ) : null}
        <DialogActions onClose={onClose} label={t("acceptOffer")} disabled={decide.busy} />
      </form>
    </Modal>
  );
}

/** After one offer was accepted: what else is open on the same property. */
function OthersDialog({ offers, onClose }: { offers: OtherOffer[]; onClose: () => void }) {
  const t = useT("deals");
  const c = useT("common");
  const format = useFormat();
  const decide = useDecision();
  const [rejected, setRejected] = useState<string[]>([]);
  return (
    <Modal title={t("othersTitle")} onClose={onClose}>
      <p>{t("othersBody")}</p>
      <ul className="ui-rows">
        {offers.map((offer) => {
          const amount = format.money(offer.amount, offer.currency);
          return (
            <li key={offer.id}>
              <span className="other-offer">
                <strong className="num">{t("otherOffer", { amount, name: offer.contactName ?? t("otherUnknown") })}</strong>
                <Link className="link" href={`/deals/${offer.deal.id}`} onClick={onClose}>
                  {offer.deal.name}
                </Link>
              </span>
              {rejected.includes(offer.id) ? (
                <span className="muted">{t("status_REJECTED")}</span>
              ) : (
                <button
                  type="button"
                  className="shell-btn"
                  data-size="sm"
                  disabled={decide.busy}
                  onClick={async () => {
                    if (await decide.run({ id: offer.id, action: "reject" })) setRejected((now) => [...now, offer.id]);
                  }}
                >
                  {t("rejectOffer")}
                </button>
              )}
            </li>
          );
        })}
      </ul>
      <div className="ui-actions" data-align="end">
        <button type="button" className="shell-btn" data-variant="primary" onClick={onClose}>
          {c("close")}
        </button>
      </div>
    </Modal>
  );
}
