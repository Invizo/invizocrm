"use client";

import Link from "next/link";
import { useRef, type KeyboardEvent, type ReactNode } from "react";
import { GoalSection, WorthSection } from "@/components/crm/results/own-figures";
import { Fig, fill, hrefOf, Key, Part, Tips, useLists, useWords } from "@/components/crm/results/parts";
import { along } from "@/components/crm/results/scale";
import { Swarm } from "@/components/crm/results/swarm";
import { useNow } from "@/components/crm/use-now";
import { useFormat } from "@/components/invizo/layout/workspace-context";
import { useLocale, useT } from "@/lib/i18n/client";
import { formatWaited } from "@/lib/i18n/format";
import type { Enquiry, PassedOn } from "@/lib/results/enquiries";
import {
  BANDS,
  byChannel,
  COMPARABLE,
  FEW,
  figuresOf,
  middle,
  peopleIn,
  shareOf,
  weekGrid,
  type Figures,
} from "@/lib/results/figures";
import type { EnquiryResults } from "@/lib/results/results";
import type { BusinessHours, DayKey } from "@/lib/support/targets";

export function EnquiriesView({ data, whole }: { data: EnquiryResults; whole: boolean }) {
  const t = useT("results");
  const figures = figuresOf(data.list, data.goal);
  return (
    <Tips>
      {data.hasExamples ? <p className="r-note">{t("examples")}</p> : null}
      {data.waiting.length ? <StillWaiting data={data} whole={whole && !data.own} /> : null}
      <InWords data={data} figures={figures} />
      <Speed data={data} figures={figures} />
      <div className="r-pair">
        <Week data={data} figures={figures} />
        <Assistant figures={figures} />
      </div>
      <Channels list={data.list} />
      {figures.solved.length + figures.rated.length ? <Care figures={figures} /> : null}
      {data.mayChange || data.estimate ? <WorthSection data={data} figures={figures} /> : null}
    </Tips>
  );
}

function StillWaiting({ data, whole }: { data: EnquiryResults; whole: boolean }) {
  const t = useT("results");
  const locale = useLocale();
  const now = useNow();
  const { agent } = useWords();
  const shown = data.waiting.slice(0, 4);
  return (
    <section className="r-wait" aria-labelledby="results-waiting">
      <h2 id="results-waiting">{t("waiting", { count: data.waiting.length })}</h2>
      <ul>
        {shown.map((person) => (
          <li key={`${person.type}:${person.id}`}>
            <div className="r-wait-who">
              <b>{person.name}</b>
              <time className="r-late" dateTime={person.since} suppressHydrationWarning>
                {formatWaited(locale, person.since, now) ?? ""}
              </time>
            </div>
            {person.property ? <span>{person.property}</span> : null}
            <p>{person.why.map((why) => t(`why_${why}`)).join(" ")}</p>
            <div className="r-wait-end">
              <span className="muted">{whole ? agent(person.agentId) : null}</span>
              <Link className="shell-btn" data-size="sm" href={hrefOf(person)}>
                {t("answerName", { name: person.name })}
              </Link>
            </div>
          </li>
        ))}
      </ul>
      {data.waiting.length > shown.length ? (
        <Link className="link" href="/today">
          {t("waitingAll")}
        </Link>
      ) : null}
    </section>
  );
}

function InWords({ data, figures }: { data: EnquiryResults; figures: Figures }) {
  const t = useT("results");
  const { day } = useWords();
  const count = data.list.length;
  const { count: before } = data.before_;
  // A period of which the workspace only saw a part would make a wrong comparison.
  const fair = !data.startedOn || data.startedOn <= data.before.from;
  const last = new Date(Date.parse(data.before.to) - 86_400_000).toISOString().slice(0, 10);
  const span = t("spanDays", { from: day(data.before.from), to: day(last) });
  const compare = !fair
    ? t("compareNone")
    : count === before
      ? t("compareSame", { span })
      : t(count > before ? "compareMore" : "compareFewer", { count: Math.abs(count - before), span, before });
  const fig = (list: Enquiry[], title: string, text: string, how?: string) => (
    <Fig kind="enquiry" list={list} title={title} text={text} how={how} />
  );
  const viewings = figures.viewings.length
    ? fig(figures.viewings, t("listViewings"), t("viewings", { count: figures.viewings.length }))
    : null;
  const valuations = figures.valuations.length
    ? fig(figures.valuations, t("listValuations"), t("valuations", { count: figures.valuations.length }))
    : null;
  const visits: ReactNode = viewings && valuations ? fill(t, "visitsBoth", { viewings, valuations }) : (viewings ?? valuations);
  const deals = figures.deals.length
    ? fig(figures.deals, t("listDealsWon"), t("deals", { count: figures.deals.length }))
    : t("noDeal");
  return (
    <p className="r-say">
      {count
        ? fill(
            t,
            "sayCount",
            { enquiries: fig(figures.all, t("listAll"), t("enquiries", { count }), t("listAllHow")) },
            { count, people: t("people", { count: peopleIn(data.list) }) },
          )
        : t("sayNone")}{" "}
      {count ? (visits ? fill(t, "sayVisits", { visits, deals }) : t("sayNoVisits")) : null} <span>{compare}</span>
    </p>
  );
}

function Speed({ data, figures }: { data: EnquiryResults; figures: Figures }) {
  const t = useT("results");
  const { lasted } = useWords();
  const { timed, byTeam, missed } = figures;
  const waits = timed.map((entry) => entry.wait!);
  const team = byTeam.map((entry) => entry.wait!);
  const answer = !figures.written.length ? (
    t("speedNone")
  ) : (
    <>
      {timed.length >= FEW ? t("speedHalf", { time: lasted(middle(waits)) }) : timed.length ? t("speedFew") : null}{" "}
      {team.length >= FEW && team.length < timed.length ? `${t("speedTeam", { time: lasted(middle(team)) })} ` : null}
      {missed.length
        ? fill(t, "speedMissed", {
            missed: <Fig kind="enquiry" list={missed} title={t("missedTitle")} text={t("messages", { count: missed.length })} />,
          })
        : null}
    </>
  );
  return (
    <Part title={t("speed")} answer={answer} how={t("speedHow", { typed: t("enquiries", { count: figures.typed.length }) })}>
      {timed.length ? (
        <>
          <Key
            entries={[
              ["bot", t("assistantFirst")],
              ["team", t("teamFirst")],
            ]}
          />
          {([false, true] as const).map((closed) => {
            const list = timed.filter((entry) => entry.closed === closed);
            const label = t(closed ? "whileClosed" : "whileOpen");
            return (
              <div key={label} className="r-swarm-row">
                <h3>
                  {label} <Fig kind="enquiry" list={list} title={label} />
                </h3>
                <Swarm list={list} />
              </div>
            );
          })}
          <div className="r-bands">
            {BANDS.map(([from, to], index) => {
              const list = timed.filter((entry) => entry.wait! >= from && entry.wait! < to);
              const band = t(`band_${index as 0 | 1 | 2 | 3 | 4}`);
              return (
                <div key={band} style={{ width: `${bandWidth(index)}%` }}>
                  <Fig kind="enquiry" list={list} title={t("bandTitle", { band })} />
                  <span>{band}</span>
                </div>
              );
            })}
          </div>
        </>
      ) : null}
      <GoalSection data={data} figures={data.goalList ? figuresOf(data.goalList, data.goal) : figures} />
    </Part>
  );
}

const bandWidth = (index: number) =>
  (index === BANDS.length - 1 ? 100 : along(BANDS[index][1])) - (index ? along(BANDS[index][0]) : 0);

const DAYS: DayKey[] = ["mon", "tue", "wed", "thu", "fri", "sat", "sun"];

/** Days after each other with the same hours share one frame. */
function framesOf(hours: BusinessHours) {
  const frames: { from: number; to: number; open: [number, number] }[] = [];
  DAYS.forEach((key, index) => {
    const open = hours.days[key];
    if (!open) return;
    const last = frames.at(-1);
    if (last && last.to === index - 1 && last.open[0] === open[0] && last.open[1] === open[1]) last.to = index;
    else frames.push({ from: index, to: index, open });
  });
  return frames;
}

function Week({ data, figures }: { data: EnquiryResults; figures: Figures }) {
  const t = useT("results");
  const words = useWords();
  const { open } = useLists();
  const box = useRef<HTMLDivElement>(null);
  const grid = weekGrid(figures.written);
  const most = Math.max(1, ...grid.flat().map((cell) => cell.length));
  const answer = figures.written.length ? (
    <>
      {fill(t, "weekSay", {
        part: (
          <Fig
            kind="enquiry"
            list={figures.closed}
            title={t("weekTitle")}
            text={t("partOf", { part: figures.closed.length, whole: figures.written.length })}
          />
        ),
        caught: figures.caughtWhileClosed.length,
      })}{" "}
      {t("weekFrame")}
    </>
  ) : (
    t("speedNone")
  );
  const move = (event: KeyboardEvent<HTMLDivElement>) => {
    const step = { ArrowRight: 1, ArrowLeft: -1, ArrowDown: 8, ArrowUp: -8 }[event.key];
    const cells = [...(box.current?.querySelectorAll("button") ?? [])];
    const at = cells.indexOf(event.target as HTMLButtonElement);
    if (!step || at < 0) return;
    event.preventDefault();
    const next = cells[at + step];
    if (!next || (Math.abs(step) === 1 && Math.floor(at / 8) !== Math.floor((at + step) / 8))) return;
    cells[at].tabIndex = -1;
    next.tabIndex = 0;
    next.focus();
  };
  return (
    <Part title={t("week")} answer={answer} how={t("weekHow")}>
      <div ref={box} className="r-week" role="group" aria-label={t("weekLabel")} onKeyDown={move}>
        {Array.from({ length: 8 }, (_, block) => (
          <span key={`h${block}`} className="r-hour" aria-hidden style={{ gridArea: `1 / ${block + 2}` }}>
            {String(block * 3).padStart(2, "0")}
          </span>
        ))}
        {grid.map((cells, weekday) => [
          <span key={`d${weekday}`} className="r-day" aria-hidden style={{ gridArea: `${weekday + 2} / 1` }}>
            {words.weekday(weekday, "short")}
          </span>,
          ...cells.map((list, block) => {
            const title = t("weekCell", {
              day: words.weekday(weekday),
              from: words.hour(block * 3),
              to: words.hour(block * 3 + 3),
            });
            const count = t("messages", { count: list.length });
            return (
              <button
                key={`${weekday}:${block}`}
                type="button"
                data-step={list.length ? Math.max(1, Math.ceil((list.length / most) * 5)) : 0}
                data-tip={`${count}|${title}`}
                style={{ gridArea: `${weekday + 2} / ${block + 2}` }}
                tabIndex={weekday || block ? -1 : 0}
                aria-label={`${count}, ${title}`}
                aria-disabled={list.length ? undefined : true}
                onClick={() => list.length && open({ kind: "enquiry", list, title })}
              >
                {list.length || ""}
              </button>
            );
          }),
        ])}
        {framesOf(data.hours).map((frame) => (
          <b
            key={frame.from}
            className="r-openhours"
            aria-hidden
            style={{
              gridArea: `${frame.from + 2} / 2 / ${frame.to + 3} / 10`,
              marginInlineStart: `${(frame.open[0] / 1440) * 100}%`,
              marginInlineEnd: `${100 - (frame.open[1] / 1440) * 100}%`,
            }}
          />
        ))}
      </div>
    </Part>
  );
}

function Assistant({ figures }: { figures: Figures }) {
  const t = useT("results");
  const { open } = useLists();
  const { byAssistant, passed } = figures;
  const reasons = new Map<PassedOn, Enquiry[]>();
  for (const entry of passed) reasons.set(entry.passed!, [...(reasons.get(entry.passed!) ?? []), entry]);
  const rows = [...reasons].sort((a, b) => b[1].length - a[1].length);
  const facts = reasons.get("fact") ?? [];
  const answer =
    byAssistant.length + passed.length
      ? fill(t, "botSay", {
          answered: (
            <Fig
              kind="enquiry"
              list={byAssistant}
              title={t("botAnswered")}
              text={t("enquiries", { count: byAssistant.length })}
            />
          ),
          passed: passed.length ? <Fig kind="enquiry" list={passed} title={t("botPassed")} /> : t("botNone"),
        })
      : t("botIdle");
  return (
    <Part title={t("bot")} answer={answer}>
      {rows.length ? (
        <ul className="r-why">
          {rows.map(([reason, list]) => (
            <li key={reason}>
              <div>
                <b>{t(`passed_${reason}`)}</b>
                <small>{t(`passed_${reason}_why`)}</small>
              </div>
              <div className="r-bar" aria-hidden>
                <i className="bot" style={{ width: `${(list.length / rows[0][1].length) * 100}%` }} />
              </div>
              <Fig kind="enquiry" list={list} title={t("botPassedFor", { reason: t(`passed_${reason}`).toLocaleLowerCase() })} />
            </li>
          ))}
        </ul>
      ) : (
        <p className="r-none">{t("botEmpty")}</p>
      )}
      {facts.length ? (
        <div className="r-goal">
          <p>{t("botFacts", { count: facts.length })}</p>
          <button
            type="button"
            className="shell-btn"
            data-size="sm"
            onClick={() => open({ kind: "enquiry", list: facts, title: t("passed_fact") })}
          >
            {t("botFactsOpen")}
          </button>
        </div>
      ) : null}
    </Part>
  );
}

function Channels({ list }: { list: Enquiry[] }) {
  const t = useT("results");
  const { channel } = useWords();
  const rows = byChannel(list).map(([key, entries]) => {
    const { visits, deals } = figuresOf(entries);
    return { key, name: channel(key), steps: [entries, visits, deals] as const };
  });
  if (!rows.length) return null;
  const most = rows[0].steps[0].length;
  const rated = rows
    .filter(({ steps }) => steps[0].length >= COMPARABLE)
    .map(({ name, steps }) => ({ name, share: shareOf(steps[1].length, steps[0].length) }))
    .sort((a, b) => b.share - a.share);
  const [best, worst] = [rated[0], rated.at(-1)!];
  const answer =
    rated.length > 1 && best.share > worst.share
      ? t("leadsSay", { best: best.name, high: best.share, worst: worst.name, low: worst.share })
      : t("leadsFew");
  return (
    <Part title={t("leads")} answer={answer} how={t("leadsHow", { count: COMPARABLE })}>
      <Key
        entries={[
          ["s1", t("viewEnquiries")],
          ["s2", t("leadsVisit")],
          ["s3", t("leadsDeal")],
        ]}
      />
      <table className="r-funnel">
        <thead>
          <tr>
            <th scope="col">{t("channel")}</th>
            <td />
            <th scope="col">{t("viewEnquiries")}</th>
            <th scope="col">{t("leadsVisits")}</th>
            <th scope="col">{t("leadsDeals")}</th>
          </tr>
        </thead>
        <tbody>
          {rows.map(({ key, name, steps }) => (
            <tr key={key}>
              <th scope="row">{name}</th>
              <td>
                <div className="r-bar" aria-hidden>
                  {steps.map((entries, index) =>
                    entries.length ? (
                      <i key={index} className={`s${index + 1}`} style={{ width: `${(entries.length / most) * 100}%` }} />
                    ) : null,
                  )}
                </div>
              </td>
              {steps.map((entries, index) => (
                <td key={index}>
                  <Fig
                    kind="enquiry"
                    list={entries}
                    title={t((["leadsChannelAll", "leadsChannelVisits", "leadsChannelDeals"] as const)[index], { channel: name })}
                  />
                </td>
              ))}
            </tr>
          ))}
        </tbody>
      </table>
    </Part>
  );
}

function Care({ figures }: { figures: Figures }) {
  const t = useT("results");
  const { lasted } = useWords();
  const format = useFormat();
  const { solved, solvedLate, rated } = figures;
  const good = rated.filter((entry) => entry.rating!.value === "happy");
  const conversations = (list: Enquiry[], title: string) => (
    <Fig kind="enquiry" list={list} title={title} text={t("conversations", { count: list.length })} />
  );
  const answer = solved.length
    ? fill(
        t,
        solved.length >= FEW ? "careSolved" : "careSolvedFew",
        { solved: conversations(solved, t("careSolvedTitle")) },
        { time: lasted(middle(solved.map((entry) => entry.solved!.minutes))) },
      )
    : t("careNone");
  return (
    <Part title={t("care")} answer={answer}>
      <p>
        {solvedLate.length ? <>{fill(t, "careLate", { late: conversations(solvedLate, t("careLateTitle")) })} </> : null}
        {rated.length
          ? fill(
              t,
              "careRated",
              { rated: <Fig kind="enquiry" list={rated} title={t("careRatedTitle")} /> },
              { good: format.number(good.length) },
            )
          : null}
      </p>
    </Part>
  );
}
