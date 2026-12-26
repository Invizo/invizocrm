"use client";

import { keepPreviousData, useQuery } from "@tanstack/react-query";
import { useState } from "react";
import { X } from "lucide-react";
import { AddressPlate } from "@/components/crm/address-plate";
import { useFormat } from "@/components/invizo/layout/workspace-context";
import { Field } from "@/components/invizo/ui/field";
import { LoadError } from "@/components/invizo/ui/load-error";
import { Modal } from "@/components/invizo/ui/modal";
import { request } from "@/lib/http/client";
import { useT } from "@/lib/i18n/client";
import type { CardChoice, PropertyCard } from "@/lib/properties/cards";

/** The server's limit, in `lib/properties/cards.ts`. */
const MOST = 5;

function Plate({ card, name, link }: { card: PropertyCard; name?: string; link?: boolean }) {
  const t = useT("support");
  const c = useT("common");
  const format = useFormat();
  const word = !card.live
    ? "homeGone"
    : card.underOffer
      ? "homeUnderOffer"
      : card.purpose === "RENT"
        ? "homeForRent"
        : "homeForSale";
  return (
    <AddressPlate
      street={name ?? card.name ?? t("homeUnknown")}
      area={card.place}
      status={t(word)}
      tone={!card.live ? "neutral" : card.underOffer ? "warning" : "success"}
      price={card.price ? format.price(card.price, card.currency, card.purpose) : ""}
      photo={card.photo}
      noPhoto={c("noPhoto")}
      href={(link && card.url) || undefined}
      newTab
    />
  );
}

/** Homes sent with a message, as the visitor sees them now. */
export function SentHomes({ homes }: { homes: PropertyCard[] }) {
  if (!homes.length) return null;
  return (
    <ul className="support-homes">
      {homes.map((card, index) => (
        <li key={card.url ?? index}>
          <Plate card={card} link />
        </li>
      ))}
    </ul>
  );
}

/** Homes waiting to go out with the reply. */
export function ChosenHomes({
  homes,
  disabled,
  onChange,
}: {
  homes: CardChoice[];
  disabled: boolean;
  onChange: (homes: CardChoice[]) => void;
}) {
  const t = useT("support");
  if (!homes.length) return null;
  return (
    <ul className="support-homes" aria-label={t("homesChosen")}>
      {homes.map((home) => (
        <li key={home.id}>
          <Plate card={home.card} name={home.name} />
          <button
            type="button"
            className="shell-icon-btn"
            data-variant="ghost"
            aria-label={t("homeRemove", { name: home.name })}
            title={t("homeRemove", { name: home.name })}
            disabled={disabled}
            onClick={() => onChange(homes.filter((other) => other.id !== home.id))}
          >
            <X size={16} strokeWidth={1.8} aria-hidden />
          </button>
          {home.addressHidden ? <p className="support-muted">{t("addressHidden")}</p> : null}
        </li>
      ))}
    </ul>
  );
}

/** Finds homes on the market and adds them to the reply. */
export function HomePicker({
  chosen,
  onChange,
  onClose,
}: {
  chosen: CardChoice[];
  onChange: (homes: CardChoice[]) => void;
  onClose: () => void;
}) {
  const t = useT("support");
  const c = useT("common");
  const [typed, setTyped] = useState("");
  const wanted = typed.trim();
  const found = useQuery({
    queryKey: ["home-cards", wanted],
    queryFn: () => request<{ homes: CardChoice[] }>(`/api/support/properties?${new URLSearchParams({ q: wanted })}`),
    placeholderData: keepPreviousData,
  });
  const homes = found.data?.homes ?? [];
  const full = chosen.length >= MOST;
  return (
    <Modal title={t("homesTitle")} onClose={onClose} maxWidth={520}>
      <div className="ui-form">
        <Field label={t("homesSearch")} hint={full ? t("homesFull", { most: MOST }) : t("homesHint")}>
          {(ids) => (
            <input
              {...ids}
              className="ui-input"
              type="search"
              autoComplete="off"
              autoFocus
              value={typed}
              onChange={(event) => setTyped(event.target.value)}
            />
          )}
        </Field>
        {found.isError && !found.data ? (
          <LoadError message={c("loadFailed", { what: t("homesWhat") })} onRetry={() => void found.refetch()} />
        ) : found.isPending ? (
          <p className="support-muted" role="status">
            {c("loading")}
          </p>
        ) : homes.length ? (
          <ul className="support-homes support-homes-found">
            {homes.map((home) => {
              const added = chosen.some((other) => other.id === home.id);
              return (
                <li key={home.id}>
                  <Plate card={home.card} name={home.name} />
                  <button
                    type="button"
                    className="shell-btn"
                    data-size="sm"
                    aria-label={t(added ? "homeRemove" : "homeAdd", { name: home.name })}
                    disabled={!added && full}
                    onClick={() => onChange(added ? chosen.filter((other) => other.id !== home.id) : [...chosen, home])}
                  >
                    {t(added ? "homeRemoveShort" : "homeAddShort")}
                  </button>
                </li>
              );
            })}
          </ul>
        ) : (
          <p className="support-muted" role="status">
            {t(wanted ? "homesNoMatch" : "homesNone")}
          </p>
        )}
        <div className="ui-actions" data-align="end">
          <button type="button" className="shell-btn" data-variant="primary" onClick={onClose}>
            {c("done")}
          </button>
        </div>
      </div>
    </Modal>
  );
}
