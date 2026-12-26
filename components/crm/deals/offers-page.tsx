"use client";

import Link from "next/link";
import { TableBox } from "@/components/invizo/ui/table-box";
import { keepPreviousData, useQuery } from "@tanstack/react-query";
import { useState } from "react";
import { AddressPlate } from "@/components/crm/address-plate";
import { offerTone } from "@/components/crm/deals/shared";
import { useFormat } from "@/components/invizo/layout/workspace-context";
import { EmptyState } from "@/components/invizo/ui/empty-state";
import { LoadError } from "@/components/invizo/ui/load-error";
import { PageHeader } from "@/components/invizo/ui/page-header";
import { StatusPill } from "@/components/invizo/ui/status-pill";
import type { OfferRow } from "@/lib/deals/offers";
import { request } from "@/lib/http/client";
import { useT } from "@/lib/i18n/client";

const STATES = ["open", "decided", "all"] as const;

/** Offers of every deal this person may see. They are answered on the page of their deal. */
export function OffersPage() {
  const t = useT("deals");
  const c = useT("common");
  const format = useFormat();
  const [state, setState] = useState<(typeof STATES)[number]>("open");
  const [mine, setMine] = useState(false);
  const query = new URLSearchParams({ state, ...(mine && { mine: "1" }) }).toString();
  const list = useQuery({
    queryKey: ["offers", query],
    queryFn: () => request<{ offers: OfferRow[] }>(`/api/offers?${query}`),
    placeholderData: keepPreviousData,
  });
  const offers = list.data?.offers;
  return (
    <div className="crm-page">
      <PageHeader title={t("offers")} subtitle={t(state === "open" ? "offersBody" : "offersBodyDecided")} />
      <div className="crm-filters">
        <div className="shell-segment" role="group" aria-label={t("offersState")}>
          {STATES.map((entry) => (
            <button key={entry} type="button" aria-pressed={state === entry} onClick={() => setState(entry)}>
              {t(`offersState_${entry}`)}
            </button>
          ))}
        </div>
        <button
          type="button"
          className="shell-chip"
          aria-pressed={mine}
          data-active={mine || undefined}
          onClick={() => setMine(!mine)}
        >
          {t("offersMine")}
        </button>
      </div>
      {list.isError && !offers ? (
        <LoadError
          message={`${c("loadFailed", { what: t("offers") })} ${c("loadFailedWhy")}`}
          onRetry={() => void list.refetch()}
        />
      ) : !offers ? (
        <p role="status">{c("loading")}</p>
      ) : offers.length ? (
        <TableBox busy={list.isPlaceholderData}>
          <table className="shell-table crm-table">
            <thead>
              <tr>
                <th>{t("offerDeal")}</th>
                <th className="num">{t("offerAmount")}</th>
                <th>{t("offerParty")}</th>
                <th>{t("offerStatus")}</th>
                <th>{t("offerEnds")}</th>
              </tr>
            </thead>
            <tbody>
              {offers.map((offer) => (
                <tr key={offer.id}>
                  <td data-main="">
                    {offer.property ? (
                      <AddressPlate
                        street={offer.property.name}
                        area={offer.property.area ?? ""}
                        price={offer.deal.name === offer.property.name ? "" : offer.deal.name}
                        photo={offer.property.photo}
                        noPhoto={c("noPhoto")}
                        href={`/deals/${offer.deal.id}`}
                      />
                    ) : (
                      <Link className="link" href={`/deals/${offer.deal.id}`}>
                        {offer.deal.name}
                      </Link>
                    )}
                  </td>
                  <td className="num" data-label={t("offerAmount")}>
                    {format.money(offer.amount, offer.currency)}
                  </td>
                  <td data-label={t("offerParty")}>
                    {offer.side === "buyer" ? (offer.contact?.name ?? t("offerSide_buyer")) : t("offerSide_seller")}
                  </td>
                  <td data-label={t("offerStatus")}>
                    <StatusPill tone={offerTone(offer.status)}>{t(`status_${offer.status}`)}</StatusPill>
                  </td>
                  <td data-label={t("offerEnds")}>
                    {offer.expiresAt ? format.dateTime(offer.expiresAt) : <span className="muted">{t("noExpiry")}</span>}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </TableBox>
      ) : (
        <EmptyState
          title={t(state === "decided" ? "offersEmptyDecided" : "offersEmpty")}
          body={t(state === "decided" ? "offersEmptyDecidedBody" : "offersEmptyBody")}
        />
      )}
    </div>
  );
}
