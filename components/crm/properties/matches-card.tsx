"use client";

import { keepPreviousData, useQuery } from "@tanstack/react-query";
import Link from "next/link";
import { useState } from "react";
import { AddressPlate } from "@/components/crm/address-plate";
import { EventForm } from "@/components/crm/calendar/event-form";
import { SendHomes } from "@/components/crm/properties/send-homes";
import { statusTone } from "@/components/crm/records/shared";
import { useFormat, useOffers } from "@/components/invizo/layout/workspace-context";
import { Card } from "@/components/invizo/ui/card";
import { CardHeader } from "@/components/invizo/ui/card-header";
import { TextField } from "@/components/invizo/ui/field";
import { LoadError } from "@/components/invizo/ui/load-error";
import { Modal } from "@/components/invizo/ui/modal";
import { RowMenu, type RowAction } from "@/components/invizo/ui/row-menu";
import { StatusPill, type StatusTone } from "@/components/invizo/ui/status-pill";
import { DialogActions } from "@/components/settings/dialog-actions";
import { request } from "@/lib/http/client";
import { useSave } from "@/lib/http/use-save";
import { useLocale, useT } from "@/lib/i18n/client";
import { formatNumber, intlTag } from "@/lib/i18n/format";
import type { MatchDetail } from "@/lib/properties/matching";
import type { MatchView, SendCheck } from "@/lib/properties/matches";

const TONES: Record<MatchView["state"], StatusTone> = {
  NEW: "info",
  SUGGESTED: "neutral",
  INTERESTED: "success",
  VIEWING: "warning",
  DECLINED: "neutral",
};
const FEW = 8;

/** "Fits: area, type. Close: price 4% over. Not known: parking." */
function useReasons() {
  const t = useT("properties");
  const locale = useLocale();
  const one = ({ criterion, fit, off, names }: MatchDetail): string => {
    if (names?.length) return names.join(", ");
    if (fit === "yes" || fit === "unknown" || off === undefined) return t(`c_${criterion}`);
    if (criterion === "bedrooms" || criterion === "bathrooms") return t(`off_${criterion}`, { count: Math.abs(off) });
    const percent = formatNumber(locale, Math.abs(off) / 100, { style: "percent", maximumFractionDigits: 1 });
    return t(`off_${criterion as "price" | "size"}_${off > 0 ? "over" : "under"}`, { percent });
  };
  const and = new Intl.ListFormat(intlTag(locale), { type: "unit" });
  return (details: MatchDetail[]) =>
    (
      [
        ["yes", "fits"],
        ["close", "close"],
        ["unknown", "unknown"],
        ["no", "misfits"],
      ] as const
    ).flatMap(([fit, key]) => {
      const list = details.filter((detail) => detail.fit === fit).map(one);
      return list.length ? [{ key, text: t(key, { list: and.format(list) }) }] : [];
    });
}

/** What fits, on both sides: buyers on a property, properties on a request. */
export function MatchesCard({
  slug,
  id,
  status,
  updatedAt,
}: {
  slug: "properties" | "requests";
  id: string;
  status: unknown;
  updatedAt: string;
}) {
  const t = useT("properties");
  const c = useT("common");
  const offers = useOffers();
  const [chosen, setChosen] = useState<string[]>([]);
  const [sending, setSending] = useState(false);
  const [all, setAll] = useState(false);
  const query = useQuery({
    queryKey: ["matches", slug, id, updatedAt],
    queryFn: async () => (await request<{ matches: MatchView[] }>(`/api/records/${slug}/${id}/matches`)).matches,
    placeholderData: keepPreviousData,
    // A change is compared in the background, so look a few more times.
    refetchInterval: ({ state }) => (state.dataUpdateCount < 4 ? 2500 : false),
  });
  const check = useQuery({
    queryKey: ["matches", "send", id],
    queryFn: () => request<SendCheck>(`/api/requests/${id}/send`),
    enabled: slug === "requests",
  });
  const title = t(slug === "properties" ? "buyers" : "homes");
  const matches = query.data;
  const active = matches?.filter((match) => match.state !== "DECLINED") ?? [];
  const declined = matches?.filter((match) => match.state === "DECLINED") ?? [];
  const mayChoose = slug === "requests" && check.data?.blocked === null;
  const reason = check.data?.blocked === "no_email" || check.data?.blocked === "no_consent" ? check.data.blocked : null;
  const row = (match: MatchView) => (
    <MatchRow
      key={match.id}
      match={match}
      side={slug}
      mayBook={offers("event:create")}
      chosen={mayChoose && match.state !== "DECLINED" ? chosen.includes(match.id) : undefined}
      onChoose={(on) => setChosen((now) => (on ? [...now, match.id] : now.filter((entry) => entry !== match.id)))}
    />
  );
  return (
    <Card>
      <CardHeader
        actions={
          mayChoose && active.length ? (
            <button
              type="button"
              className="shell-btn"
              data-size="sm"
              data-variant={chosen.length ? "primary" : undefined}
              disabled={!chosen.length}
              onClick={() => setSending(true)}
            >
              {chosen.length ? t("send", { count: chosen.length }) : t("sendNone")}
            </button>
          ) : null
        }
      >
        {title}
      </CardHeader>
      {query.isError && !matches ? (
        <LoadError message={c("loadFailed", { what: title })} onRetry={() => void query.refetch()} />
      ) : !matches ? (
        <p role="status" className="crm-pad">
          {c("loading")}
        </p>
      ) : (
        <>
          {reason && active.length ? <p className="crm-pad muted">{t(`blocked_${reason}`)}</p> : null}
          {active.length ? (
            <ul className="ui-rows">{active.slice(0, all ? undefined : FEW).map(row)}</ul>
          ) : (
            <p className="muted crm-pad">
              {slug === "properties"
                ? t(status === "ACTIVE" ? "buyersEmptyLive" : "buyersEmpty")
                : t(status === "OPEN" ? "homesEmpty" : "homesClosed")}
            </p>
          )}
          {!all && active.length > FEW ? (
            <div className="crm-pad">
              <button type="button" className="shell-btn" data-size="sm" onClick={() => setAll(true)}>
                {t("showMatches", { count: active.length })}
              </button>
            </div>
          ) : null}
          {declined.length ? (
            <details className="match-declined">
              <summary>{t("declinedCount", { count: declined.length })}</summary>
              <ul className="ui-rows">{declined.map(row)}</ul>
            </details>
          ) : null}
        </>
      )}
      {sending ? (
        <SendHomes
          requestId={id}
          to={check.data?.to ?? ""}
          contact={active[0]?.request.contact?.name ?? ""}
          matches={active.filter((match) => chosen.includes(match.id))}
          onClose={() => setSending(false)}
          onSent={() => {
            setSending(false);
            setChosen([]);
          }}
        />
      ) : null}
    </Card>
  );
}

function MatchRow({
  match,
  side,
  mayBook,
  chosen,
  onChoose,
}: {
  match: MatchView;
  side: "properties" | "requests";
  mayBook: boolean;
  chosen?: boolean;
  onChoose: (on: boolean) => void;
}) {
  const t = useT("properties");
  const r = useT("records");
  const c = useT("common");
  const format = useFormat();
  const reasons = useReasons()(match.details);
  const [open, setOpen] = useState<"decline" | "book" | null>(null);
  const { property, request: wish, state, returned } = match;
  const refresh = [["matches"], ["timeline"]];
  const save = useSave((next: string) => request(`/api/matches/${match.id}`, { method: "PATCH", body: { state: next } }), {
    done: t("matchSaved"),
    refresh,
  });
  const status = (value: string) => r(`status_${value}` as "status_ACTIVE");
  const name = side === "properties" ? (wish.contact?.name ?? wish.name) : property.name;
  const live = property.status === "ACTIVE" || property.status === "UNDER_OFFER";
  const actions: RowAction[] = !match.canWork
    ? []
    : state === "DECLINED"
      ? [{ label: t("takeBack"), onSelect: () => void save.run("SUGGESTED") }]
      : [
          ...(["SUGGESTED", "INTERESTED"] as const)
            .filter((next) => next !== state)
            .map((next) => ({ label: t(`mark_${next}`), onSelect: () => void save.run(next) })),
          ...(mayBook ? [{ label: t("bookViewing"), onSelect: () => setOpen("book") }] : []),
          { label: t("decline"), onSelect: () => setOpen("decline") },
        ];
  const back =
    returned &&
    (returned.why === "status"
      ? t("returnedStatus", { before: returned.before ? status(returned.before) : "" })
      : returned.before
        ? t("returnedPrice", { before: format.money(returned.before, property.currency) })
        : t("returnedPriceNone"));
  return (
    <li className="match">
      {chosen !== undefined ? (
        <label className="ui-check match-choose">
          <input
            type="checkbox"
            aria-label={t("choose", { name })}
            checked={chosen}
            disabled={!live}
            onChange={(event) => onChoose(event.target.checked)}
          />
        </label>
      ) : null}
      <div className="match-main">
        {side === "properties" ? (
          <div className="match-who">
            {wish.contact ? (
              <Link className="link" href={`/contacts/${wish.contact.id}`}>
                {wish.contact.name}
              </Link>
            ) : null}
            <Link className="link match-wish" href={`/requests/${wish.id}`}>
              {wish.name}
            </Link>
          </div>
        ) : (
          <AddressPlate
            street={property.name}
            area={property.area ?? ""}
            status={status(property.status)}
            tone={statusTone(property.status)}
            price={property.price ? format.price(property.price, property.currency, property.purpose) : t("noPrice")}
            photo={property.photo}
            noPhoto={t("noPhoto")}
            href={`/properties/${property.id}`}
          />
        )}
        <p className="match-state">
          <StatusPill tone={TONES[state]}>{t(`state_${state}`)}</StatusPill>
          <strong className="num">{t("score", { score: match.score })}</strong>
          {match.sentAt ? <span className="muted">{t("sentOn", { date: format.date(match.sentAt) })}</span> : null}
        </p>
        <ul className="match-why">
          {back ? <li>{back}</li> : null}
          {state === "DECLINED" && match.reason ? <li>{match.reason}</li> : null}
          {reasons.map((entry) => (
            <li key={entry.key} className={entry.key === "fits" ? "muted" : undefined}>
              {entry.text}
            </li>
          ))}
        </ul>
      </div>
      <RowMenu label={c("moreActions", { name })} actions={actions} />
      {open === "decline" ? <Decline match={match} name={name} refresh={refresh} onClose={() => setOpen(null)} /> : null}
      {open === "book" ? (
        <EventForm
          from={{ type: "VIEWING", contacts: wish.contact ? [wish.contact] : [], property }}
          onClose={() => setOpen(null)}
          onSaved={() => void save.run("VIEWING")}
        />
      ) : null}
    </li>
  );
}

function Decline({
  match,
  name,
  refresh,
  onClose,
}: {
  match: MatchView;
  name: string;
  refresh: string[][];
  onClose: () => void;
}) {
  const t = useT("properties");
  const [reason, setReason] = useState("");
  const save = useSave(() => request(`/api/matches/${match.id}`, { method: "PATCH", body: { state: "DECLINED", reason } }), {
    quiet: true,
    done: t("matchSaved"),
    refresh,
    onDone: onClose,
  });
  return (
    <Modal title={t("declineTitle", { name })} onClose={onClose}>
      <form
        className="ui-form"
        noValidate
        onSubmit={(event) => {
          event.preventDefault();
          void save.run();
        }}
      >
        <TextField
          label={t("declineReason")}
          hint={t("declineHint")}
          value={reason}
          onChange={setReason}
          maxLength={500}
          error={save.fields.reason ?? save.error?.message}
        />
        <DialogActions onClose={onClose} label={t("decline")} disabled={save.busy} />
      </form>
    </Modal>
  );
}
