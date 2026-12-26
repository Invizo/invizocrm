"use client";

import Link from "next/link";
import { createContext, Fragment, useContext, useId, useState, type ReactNode, type SyntheticEvent } from "react";
import { useFormat } from "@/components/invizo/layout/workspace-context";
import { Modal } from "@/components/invizo/ui/modal";
import { useLocale, useT } from "@/lib/i18n/client";
import { formatDate, formatLasted } from "@/lib/i18n/format";
import type { Translate, Values } from "@/lib/i18n/translate";
import type { ClosedHome, OpenDeal, Payment } from "@/lib/results/deals";
import type { Enquiry } from "@/lib/results/enquiries";
import { CHANNELS } from "@/lib/results/figures";
import type { Waiting } from "@/lib/today/today";
import type { results } from "@/messages/en/results";

export type Text = Translate<typeof results>;

/** A figure is always made from a list of records, so the number and the list it opens cannot differ. */
export type Listed = { title: string; how?: string } & (
  | { kind: "enquiry"; list: Enquiry[] }
  | { kind: "home"; list: ClosedHome[] }
  | { kind: "deal"; list: OpenDeal[] }
  | { kind: "money"; list: Payment[] }
  | { kind: "waiting"; list: Waiting[] }
);

type Shared = { names: Record<string, string>; open: (listed: Listed) => void };
const Lists = createContext<Shared>({ names: {}, open: () => {} });
export const useLists = () => useContext(Lists);

export function ListProvider({ names, children }: { names: Record<string, string>; children: ReactNode }) {
  const [listed, setListed] = useState<Listed | null>(null);
  return (
    <Lists.Provider value={{ names, open: setListed }}>
      {children}
      {listed ? <ListDialog listed={listed} onClose={() => setListed(null)} /> : null}
    </Lists.Provider>
  );
}

/** A number that opens its records. Nothing to open is a plain zero. */
export function Fig({ text, label, ...listed }: Listed & { text?: string; label?: string }) {
  const { open } = useLists();
  const format = useFormat();
  if (!listed.list.length && !text) return <span className="num">{format.number(0)}</span>;
  const shown = text ?? format.number(listed.list.length);
  return (
    <button type="button" className="r-fig" aria-label={`${shown}, ${label ?? listed.title}`} onClick={() => open(listed)}>
      {shown}
    </button>
  );
}

/** A sentence with figures in it: every `{name}` of the text may be a piece of the page. */
export function fill(t: Text, key: Parameters<Text>[0], nodes: Record<string, ReactNode>, values: Values = {}): ReactNode {
  const marks = Object.fromEntries(Object.keys(nodes).map((name) => [name, `\u0001${name}\u0001`]));
  return t(key, { ...values, ...marks })
    .split("\u0001")
    .map((piece, index) => <Fragment key={index}>{index % 2 ? nodes[piece] : piece}</Fragment>);
}

/** One chapter of the page: a question, its answer in words, then the chart. */
export function Part({
  title,
  answer,
  how,
  children,
}: {
  title: string;
  answer: ReactNode;
  how?: ReactNode;
  children?: ReactNode;
}) {
  const t = useT("results");
  const id = useId();
  return (
    <section className="r-part" aria-labelledby={id}>
      <header>
        <h2 id={id}>{title}</h2>
        <p>{answer}</p>
      </header>
      {children}
      {how ? (
        <details className="r-how">
          <summary>{t("how")}</summary>
          <p>{how}</p>
        </details>
      ) : null}
    </section>
  );
}

export function Key({ entries }: { entries: [string, string][] }) {
  return (
    <ul className="r-key">
      {entries.map(([tone, label]) => (
        <li key={tone}>
          <i className={tone} aria-hidden />
          {label}
        </li>
      ))}
    </ul>
  );
}

export function useWords() {
  const t = useT("results");
  const locale = useLocale();
  const { names } = useLists();
  return {
    lasted: (minutes: number) => formatLasted(locale, minutes),
    channel: (channel: string) =>
      (CHANNELS as readonly string[]).includes(channel) || channel === "other"
        ? t(`channel_${channel as (typeof CHANNELS)[number]}`)
        : channel,
    agent: (id: string | null) => (id ? (names[id] ?? "") : t("noAgent")),
    /** A day of the calendar, whatever the clock of the reader. */
    day: (day: string) => formatDate(locale, `${day}T12:00:00Z`, { day: "numeric", month: "short", timeZone: "UTC" }),
    month: (month: string, long = true) =>
      formatDate(locale, `${month}-15T12:00:00Z`, { month: long ? "long" : "short", timeZone: "UTC" }),
    /** Monday is 0. */
    weekday: (index: number, width: "long" | "short" = "long") =>
      formatDate(locale, new Date(Date.UTC(2024, 0, 1 + index, 12)), { weekday: width, timeZone: "UTC" }),
    hour: (hour: number) => formatDate(locale, new Date(Date.UTC(2024, 0, 1, hour)), { timeStyle: "short", timeZone: "UTC" }),
  };
}

export function useAnswerWords() {
  const t = useT("results");
  const { lasted } = useWords();
  return (entry: Enquiry): string => {
    if (entry.typed) return t("typedIn");
    if (entry.by) return entry.wait === null ? t("pickedUp") : t(`answeredBy_${entry.by}`, { time: lasted(entry.wait) });
    return t(entry.noAnswer ? `no_${entry.noAnswer}` : "no_none");
  };
}

export const sumOf = (list: readonly { amount: number }[]) => list.reduce((sum, entry) => sum + entry.amount, 0);

function ListDialog({ listed, onClose }: { listed: Listed; onClose: () => void }) {
  const t = useT("results");
  const format = useFormat();
  const words = useWords();
  const answered = useAnswerWords();
  const count = listed.list.length;
  const how = {
    enquiry: t("enquiries", { count }),
    home: t("listHomes", { count }),
    deal: t("listDeals", { count }),
    money: t("listPayments", { count }),
    waiting: t("people", { count }),
  }[listed.kind];
  const amount =
    listed.kind === "money" && listed.list[0]
      ? t("listMoney", { amount: format.money(sumOf(listed.list), listed.list[0].currency) })
      : null;
  const name = (label: string, href: string, small?: string) => (
    <>
      <Link className="link" href={href}>
        {label}
      </Link>
      {small ? <small>{small}</small> : null}
    </>
  );
  const [head, rows]: [string[], { key: string; cells: ReactNode[] }[]] = (() => {
    if (listed.kind === "enquiry")
      return [
        [t("person"), t("askedAbout"), t("channel"), t("firstAnswer"), t("agent")],
        listed.list.map((entry) => ({
          key: entry.id,
          cells: [
            name(entry.name, entry.href, format.dateTime(entry.at)),
            entry.about ?? "",
            words.channel(entry.channel),
            answered(entry),
            words.agent(entry.agentId),
          ],
        })),
      ];
    if (listed.kind === "home")
      return [
        [t("home"), t("offer"), t("signed"), t("agent")],
        listed.list.map((entry) => ({
          key: entry.id,
          cells: [
            name(entry.home, entry.href, t(entry.purpose === "RENT" ? "rentedOn" : "soldOn", { day: words.day(entry.on) })),
            entry.offer === null ? t("noOffer") : t("afterDays", { count: entry.offer }),
            t("afterDays", { count: entry.days }),
            words.agent(entry.agentId),
          ],
        })),
      ];
    if (listed.kind === "deal")
      return [
        [t("home"), t("client"), t("stage"), t("commission"), t("agent")],
        listed.list.map((entry) => ({
          key: entry.id,
          cells: [
            name(entry.home, entry.href),
            entry.client ?? "",
            `${entry.stage.name}, ${t("days", { count: entry.days })}`,
            entry.fee === null ? "" : format.money(entry.fee, entry.currency),
            entry.agentIds.length ? entry.agentIds.map(words.agent).filter(Boolean).join(", ") : t("noAgent"),
          ],
        })),
      ];
    if (listed.kind === "money")
      return [
        [t("home"), t("state"), t("commission"), t("agent")],
        listed.list.map((entry) => ({
          key: entry.id,
          cells: [
            name(entry.home, entry.href, words.month(entry.month)),
            t(`cash_${entry.state}`),
            format.money(entry.amount, entry.currency),
            entry.agentId ? words.agent(entry.agentId) : "",
          ],
        })),
      ];
    return [
      [t("person"), t("state"), t("agent")],
      listed.list.map((entry) => ({
        key: `${entry.type}:${entry.id}`,
        cells: [
          name(entry.name, hrefOf(entry), format.dateTime(entry.since)),
          entry.why.map((why) => t(`why_${why}`)).join(" "),
          words.agent(entry.agentId),
        ],
      })),
    ];
  })();
  return (
    <Modal title={listed.title} maxWidth={760} onClose={onClose}>
      <p className="muted">
        {how}
        {amount ? `, ${amount}` : "."} {listed.how}
      </p>
      <div className="shell-table-wrap r-list" tabIndex={0} role="group" aria-label={listed.title}>
        <table className="shell-table crm-table">
          <thead>
            <tr>
              {head.map((label) => (
                <th key={label} scope="col">
                  {label}
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            {rows.map((row) => (
              <tr key={row.key}>
                {row.cells.map((cell, index) => (
                  <td key={head[index]} {...(index ? { "data-label": head[index] } : { "data-main": true })}>
                    {cell}
                  </td>
                ))}
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </Modal>
  );
}

/** Where someone who waits is answered: the conversation when there is one, else the record. */
export const hrefOf = (person: Waiting) =>
  person.ticketId ? `/support/inbox?ticket=${person.ticketId}` : `/${person.slug}/${person.id}`;

/** What a mark of a chart stands for, beside the pointer or the focused mark. Lines are parted by "|". */
export function Tips({ children }: { children: ReactNode }) {
  const [tip, setTip] = useState<{ lines: string[]; left: number; top: number } | null>(null);
  const show = (event: SyntheticEvent) => {
    const mark = (event.target as HTMLElement).closest<HTMLElement>("[data-tip]");
    if (!mark) return setTip(null);
    const box = mark.getBoundingClientRect();
    const left = Math.min(Math.max(8, box.left + Math.min(box.width, 40) / 2), window.innerWidth - 268);
    setTip({ lines: mark.dataset.tip!.split("|"), left, top: box.bottom + 8 });
  };
  const hide = () => setTip(null);
  return (
    <div
      onPointerOver={show}
      onPointerLeave={hide}
      onFocus={show}
      onBlur={hide}
      onKeyDown={(event) => event.key === "Escape" && hide()}
    >
      {children}
      {tip ? (
        <div className="r-tip" aria-hidden style={{ left: tip.left, top: tip.top }}>
          {tip.lines.map((line, index) => (index ? <span key={index}>{line}</span> : <b key={index}>{line}</b>))}
        </div>
      ) : null}
    </div>
  );
}
