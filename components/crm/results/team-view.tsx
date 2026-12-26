"use client";

import type { ReactNode } from "react";
import { Fig, Part, sumOf, useWords } from "@/components/crm/results/parts";
import { useFormat } from "@/components/invizo/layout/workspace-context";
import { Avatar } from "@/components/invizo/ui/avatar";
import { useT } from "@/lib/i18n/client";
import type { DealResults, Payment } from "@/lib/results/deals";
import { FEW, figuresOf, middle } from "@/lib/results/figures";
import type { Common, EnquiryResults } from "@/lib/results/results";

/** One line for each colleague, in the order of the team list. */
export function TeamView({ data, deals, agent }: { data: EnquiryResults; deals: Common & DealResults; agent: string }) {
  const t = useT("results");
  const format = useFormat();
  const words = useWords();
  const people = agent === "all" ? data.people : data.people.filter((person) => person.id === agent);
  const waitingOf = (id: string) => data.waiting.filter((person) => person.agentId === id);
  const most = people
    .map((person) => ({ name: person.name, count: waitingOf(person.id).length }))
    .sort((a, b) => b.count - a.count)[0];
  const answer = data.own
    ? t("teamMineSay")
    : people.length === 1
      ? t("teamOne", { name: people[0].name })
      : most?.count
        ? t("teamMost", most)
        : t("teamNobody");
  const paidIn = deals.payments.filter(
    (entry) => entry.state === "paid" && entry.month >= data.span.from.slice(0, 7) && entry.month < after(data.span.to),
  );

  const cells = (id: string, name: string): [string, ReactNode][] => {
    const figures = figuresOf(
      data.list.filter((entry) => entry.agentId === id),
      data.goal,
    );
    const title = (what: string) => t("teamList", { name, what: what.toLocaleLowerCase() });
    const homes = deals.homes.filter((home) => home.agentId === id);
    const paid = byCurrency(paidIn.filter((entry) => entry.agentId === id));
    const waiting = waitingOf(id);
    const stuck = deals.open.filter((deal) => deal.stuck && deal.agentIds.includes(id));
    const team = figures.byTeam.map((entry) => entry.wait!);
    return [
      [t("viewEnquiries"), <Fig key="n" kind="enquiry" list={figures.all} title={title(t("viewEnquiries"))} />],
      [
        t("teamTime"),
        team.length >= FEW ? (
          words.lasted(middle(team))
        ) : (
          <span key="t" className="muted">
            {t(team.length ? "teamFew" : "teamNone")}
          </span>
        ),
      ],
      [t("teamViewings"), <Fig key="v" kind="enquiry" list={figures.viewings} title={title(t("teamViewings"))} />],
      [t("teamSigned"), <Fig key="s" kind="home" list={homes} title={title(t("teamSigned"))} />],
      ...(deals.commission
        ? [
            [
              t("teamPaid"),
              paid.length ? (
                <span key="p" className="r-stacked">
                  {paid.map(([currency, list]) => (
                    <Fig
                      key={currency}
                      kind="money"
                      list={list}
                      title={title(t("teamPaid"))}
                      text={format.money(sumOf(list), currency)}
                    />
                  ))}
                </span>
              ) : (
                format.number(0)
              ),
            ] as [string, ReactNode],
          ]
        : []),
      [
        t("teamLook"),
        waiting.length + stuck.length ? (
          <span key="l" className="r-stacked">
            {waiting.length ? (
              <Fig
                kind="waiting"
                list={waiting}
                title={title(t("teamWaitingList"))}
                text={t("teamWaiting", { count: waiting.length })}
              />
            ) : null}
            {stuck.length ? (
              <Fig kind="deal" list={stuck} title={title(t("stuckTitle"))} text={t("teamStuck", { count: stuck.length })} />
            ) : null}
          </span>
        ) : (
          <span key="l" className="muted">
            {t("teamFine")}
          </span>
        ),
      ],
    ];
  };
  const rows = people.map((person) => ({ person, cells: cells(person.id, person.name) }));

  return (
    <Part title={t(data.own ? "teamMine" : "team")} answer={answer} how={t("teamHow")}>
      <table className="r-team">
        <thead>
          <tr>
            <th scope="col">{t("agent")}</th>
            {rows[0]?.cells.map(([label]) => (
              <th key={label} scope="col">
                {label}
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          {rows.map(({ person, cells }) => (
            <tr key={person.id}>
              <th scope="row">
                <span className="r-name">
                  <Avatar name={person.name} size={34} />
                  <b>{person.name}</b>
                </span>
              </th>
              {cells.map(([label, cell]) => (
                <td key={label} data-label={label}>
                  {cell}
                </td>
              ))}
            </tr>
          ))}
        </tbody>
      </table>
    </Part>
  );
}

/** The first month a period no longer covers, from the first day after it. */
const after = (to: string) => (to.endsWith("-01") ? to.slice(0, 7) : `${to.slice(0, 7)}~`);

function byCurrency(list: Payment[]): [string, Payment[]][] {
  const found = new Map<string, Payment[]>();
  for (const entry of list) found.set(entry.currency, [...(found.get(entry.currency) ?? []), entry]);
  return [...found];
}
