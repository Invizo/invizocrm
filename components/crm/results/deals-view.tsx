"use client";

import Link from "next/link";
import { useState } from "react";
import { Fig, fill, Key, Part, sumOf, Tips, useLists, useWords } from "@/components/crm/results/parts";
import { useFormat, useWorkspace } from "@/components/invizo/layout/workspace-context";
import { useLocale, useT } from "@/lib/i18n/client";
import { formatMoney } from "@/lib/i18n/format";
import type { ClosedHome, DealResults, OpenDeal, Payment } from "@/lib/results/deals";
import { FEW } from "@/lib/results/figures";
import type { Common } from "@/lib/results/results";

type Data = Common & DealResults;

export function DealsView({ data }: { data: Data }) {
  return (
    <Tips>
      <Stuck data={data} />
      {data.commission ? <Cash data={data} /> : null}
      <Homes data={data} />
    </Tips>
  );
}

function Stuck({ data }: { data: Data }) {
  const t = useT("results");
  const format = useFormat();
  const words = useWords();
  const { open } = data;
  const late = open.filter((deal) => deal.stuck);
  const longest = Math.max(1, ...open.flatMap((deal) => [deal.days, deal.stage.limit ?? 0]));
  const worth = new Map<string, number>();
  for (const deal of late) if (deal.fee) worth.set(deal.currency, (worth.get(deal.currency) ?? 0) + deal.fee);
  const stages = [...new Map(open.map((deal) => [deal.stage.id, deal.stage])).values()];
  const answer = !open.length ? (
    t("stuckEmpty")
  ) : !late.length ? (
    t("stuckNone")
  ) : (
    <>
      {fill(t, "stuckSay", {
        part: (
          <Fig kind="deal" list={late} title={t("stuckTitle")} text={t("partOf", { part: late.length, whole: open.length })} />
        ),
      })}{" "}
      {worth.size
        ? t("stuckWorth", { amount: [...worth].map(([currency, amount]) => format.money(amount, currency)).join(" + ") })
        : null}
    </>
  );
  const about = (deal: OpenDeal) => {
    const agent = data.own ? "" : deal.agentIds.map(words.agent).filter(Boolean).join(", ");
    return deal.client && agent ? t("stuckWith", { client: deal.client, agent }) : (deal.client ?? agent);
  };
  return (
    <Part title={t("stuck")} answer={answer} how={t("stuckHow")}>
      {open.length ? (
        <>
          <Key
            entries={[
              ["bot", t("stuckDays")],
              ["late", t("stuckLate")],
              ["usual", t("stuckLimit")],
            ]}
          />
          <div className="r-stages">
            {stages.map((stage) => {
              const list = open.filter((deal) => deal.stage.id === stage.id);
              return (
                <section key={stage.id}>
                  <h3>
                    {stage.name} <Fig kind="deal" list={list} title={stage.name} />
                    <small>{stage.limit ? t("stuckLimitOf", { count: stage.limit }) : t("stuckNoLimit")}</small>
                  </h3>
                  <ul>
                    {list.slice(0, 50).map((deal) => (
                      <li key={deal.id}>
                        <Link className="r-deal" href={deal.href}>
                          <span className="r-deal-home">
                            <b>{deal.home}</b>
                            <small>{about(deal)}</small>
                          </span>
                          <span className="r-track" aria-hidden>
                            {stage.limit ? <em style={{ left: `${(stage.limit / longest) * 100}%` }} /> : null}
                            <i className={deal.stuck ? "late" : "bot"} style={{ width: `${(deal.days / longest) * 100}%` }} />
                          </span>
                          <span className="r-deal-say">
                            {t("days", { count: deal.days })}
                            {deal.stuck && stage.limit && deal.days > stage.limit ? (
                              <small>{t("stuckOver", { count: deal.days - stage.limit })}</small>
                            ) : null}
                          </span>
                          <span className="num r-deal-fee">{deal.fee === null ? "" : format.money(deal.fee, deal.currency)}</span>
                        </Link>
                      </li>
                    ))}
                  </ul>
                </section>
              );
            })}
          </div>
        </>
      ) : null}
    </Part>
  );
}

const STATES = ["paid", "owed", "hope"] as const;
/** The step between two lines: 1, 2 or 5 with zeros, so that there are at most four. */
function stepFor(peak: number): number {
  const zeros = 10 ** Math.floor(Math.log10(Math.max(1, peak / 4)));
  return [1, 2, 5, 10].map((digit) => digit * zeros).find((step) => peak / step <= 4)!;
}

function Cash({ data }: { data: Data }) {
  const t = useT("results");
  const format = useFormat();
  const words = useWords();
  const locale = useLocale();
  const { open } = useLists();
  const { currency: own } = useWorkspace();
  const currencies = [...new Set(data.payments.map((entry) => entry.currency))].sort(
    (a, b) => Number(b === own) - Number(a === own) || a.localeCompare(b),
  );
  const [chosen, setChosen] = useState<string | null>(null);
  const currency = chosen && currencies.includes(chosen) ? chosen : (currencies[0] ?? own);
  const inCurrency = data.payments.filter((entry) => entry.currency === currency);
  const month = data.months[2];
  const paid = inCurrency.filter((entry) => entry.state === "paid" && entry.month === month);
  const owed = inCurrency.filter((entry) => entry.state === "owed");
  const columns = data.months.map((name) => ({
    name,
    parts: STATES.map((state) => ({ state, list: inCurrency.filter((entry) => entry.state === state && entry.month === name) })),
  }));
  const totalOf = (parts: { list: Payment[] }[]) => parts.reduce((sum, part) => sum + sumOf(part.list), 0);
  const peak = Math.max(1, ...columns.map((column) => totalOf(column.parts)));
  const step = stepFor(peak);
  const ceiling = Math.ceil(peak / step) * step;
  const short = (value: number) => formatMoney(locale, value, currency, { notation: "compact", maximumFractionDigits: 1 });
  const amount = (list: Payment[], title: string) => (
    <Fig kind="money" list={list} title={title} text={format.money(sumOf(list), currency)} />
  );
  const answer = !data.payments.length ? (
    t("cashEmpty")
  ) : (
    <>
      {paid.length
        ? fill(t, "cashPaid", { amount: amount(paid, `${words.month(month)}: ${t("cash_paid")}`) }, { month: words.month(month) })
        : t("cashPaidNone", { month: words.month(month) })}{" "}
      {owed.length ? fill(t, "cashOwed", { amount: amount(owed, t("cash_owed")) }) : null}
    </>
  );
  return (
    <Part title={t("cash")} answer={answer} how={t("cashHow")}>
      {currencies.length > 1 ? (
        <select
          className="shell-select r-currency"
          aria-label={t("currency")}
          value={currency}
          onChange={(event) => setChosen(event.target.value)}
        >
          {currencies.map((entry) => (
            <option key={entry}>{entry}</option>
          ))}
        </select>
      ) : null}
      {columns.some((column) => totalOf(column.parts)) ? (
        <>
          <Key entries={STATES.map((state) => [state, t(`cash_${state}`)])} />
          <div className="r-cols">
            <div className="r-axis" aria-hidden>
              {Array.from({ length: Math.round(ceiling / step) + 1 }, (_, index) => (
                <span key={index} style={{ bottom: `${((index * step) / ceiling) * 100}%` }}>
                  {short(index * step)}
                </span>
              ))}
            </div>
            {columns.map(({ name, parts }) => (
              <div key={name} className="r-col">
                <div className="r-stack">
                  {parts
                    .filter((part) => part.list.length)
                    .reverse()
                    .map(({ state, list }) => {
                      const title = `${words.month(name)}: ${t(`cash_${state}`)}`;
                      const sum = format.money(sumOf(list), currency);
                      return (
                        <button
                          key={state}
                          type="button"
                          className={state}
                          style={{ height: `${(sumOf(list) / ceiling) * 100}%` }}
                          aria-label={`${title}, ${sum}`}
                          data-tip={`${sum}|${t(`cash_${state}`)}|${words.month(name)}, ${t("listPayments", { count: list.length })}`}
                          onClick={() => open({ kind: "money", list, title })}
                        />
                      );
                    })}
                </div>
                <b>{format.money(totalOf(parts), currency)}</b>
                <span>{words.month(name, false)}</span>
              </div>
            ))}
          </div>
        </>
      ) : (
        <p className="r-none">{t("cashNone")}</p>
      )}
      {data.undated ? <p className="r-under">{t("cashUndated", { count: data.undated })}</p> : null}
    </Part>
  );
}

function Homes({ data }: { data: Data }) {
  const t = useT("results");
  const { homes } = data;
  const slowest = homes.find((home) => home.purpose === "SALE");
  const answer = !homes.length
    ? t("timeNone")
    : !slowest
      ? t("timeNoSale")
      : slowest.offer === null
        ? t("timeSayPlain", { home: slowest.home, days: t("days", { count: slowest.days }) })
        : t("timeSay", { home: slowest.home, days: t("days", { count: slowest.days }), offer: slowest.offer });
  return (
    <Part title={t("time")} answer={answer} how={t("timeHow", { count: FEW })}>
      {homes.length ? (
        <>
          <Key
            entries={[
              ["s3", t("timeOffer")],
              ["s2", t("timeSigned")],
            ]}
          />
          <div className="r-two">
            <HomeGroup homes={homes} purpose="SALE" title={t("sold")} />
            <HomeGroup homes={homes} purpose="RENT" title={t("rented")} />
          </div>
        </>
      ) : (
        <p className="r-none">{t("timeEmpty")}</p>
      )}
    </Part>
  );
}

function HomeGroup({ homes, purpose, title }: { homes: ClosedHome[]; purpose: ClosedHome["purpose"]; title: string }) {
  const t = useT("results");
  const list = homes.filter((home) => home.purpose === purpose);
  if (!list.length) return null;
  const longest = Math.max(1, ...homes.map((home) => home.days));
  const average = Math.round(list.reduce((sum, home) => sum + home.days, 0) / list.length);
  return (
    <section>
      <h3>
        {title} <Fig kind="home" list={list} title={title} />
        <small>{list.length >= FEW ? t("timeAverage", { count: average }) : t("timeFew")}</small>
      </h3>
      <ul className="r-homes">
        {list.slice(0, 50).map((home) => (
          <li
            key={home.id}
            data-tip={[
              home.home,
              home.offer === null ? t("noOffer") : `${t("offer")} ${t("afterDays", { count: home.offer })}`,
              `${t("signed")} ${t("afterDays", { count: home.days })}`,
            ].join("|")}
          >
            <Link href={home.href}>{home.home}</Link>
            <span className="r-track" aria-hidden>
              <i className="s2" style={{ width: `${(home.days / longest) * 100}%` }} />
              {home.offer === null ? null : <i className="s3" style={{ width: `${(home.offer / longest) * 100}%` }} />}
            </span>
            <span className="num">{home.days}</span>
          </li>
        ))}
      </ul>
    </section>
  );
}
