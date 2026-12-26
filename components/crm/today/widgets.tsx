"use client";

import Link from "next/link";
import { Check, House, MapPin, Phone } from "lucide-react";
import type { ComponentType, ReactNode } from "react";
import { AddressPlate } from "@/components/crm/address-plate";
import { TaskRows } from "@/components/crm/calendar/task-list";
import { fill as fillText, Key, Tips } from "@/components/crm/results/parts";
import { useNow } from "@/components/crm/use-now";
import { WaitingTime } from "@/components/crm/waiting-time";
import { useFormat, useOffers, useWorkspace } from "@/components/invizo/layout/workspace-context";
import { Avatar } from "@/components/invizo/ui/avatar";
import { RowMenu, type RowAction } from "@/components/invizo/ui/row-menu";
import type { EventView } from "@/lib/calendar/events";
import { localTime, momentOf } from "@/lib/calendar/time";
import { request } from "@/lib/http/client";
import { useSave } from "@/lib/http/use-save";
import { useLocale, useT } from "@/lib/i18n/client";
import type { Translate } from "@/lib/i18n/translate";
import { formatDate, formatLasted, formatWaited } from "@/lib/i18n/format";
import { websitePath } from "@/lib/support/permissions";
import { mapLink } from "@/lib/today/map-link";
import type { Waiting } from "@/lib/today/today";
import type { Step, WidgetData } from "@/lib/today/widget-data";
import type { Widget } from "@/lib/today/widgets";
import type { today } from "@/messages/en/today";

export type Doing = { onCall: (person: Waiting) => void; onOpen: (eventId: string) => void; fresh: boolean };
type Shows<N extends Widget> = { data: NonNullable<WidgetData[N]>; doing: Doing };

/** A widget with nothing to do steps back into the line at the end of the page. */
export function isEmpty(name: Widget, data: WidgetData[Widget], fresh: boolean): boolean {
  if (data === null) return true;
  // "Nobody is waiting" is good news, except in a workspace nobody can have written to.
  if (name === "waiting") return fresh && !(data as WidgetData["waiting"]).people.length;
  if (name === "day") return fresh && !(data as WidgetData["day"]).events.length && !(data as WidgetData["day"]).next;
  if (name === "ahead") return fresh;
  return false;
}

export function hrefOf(
  name: Widget,
  data: WidgetData[Widget] | undefined,
): { label: Extract<keyof typeof today, `all_${string}`>; href: string } | null {
  switch (name) {
    case "setup":
      return null;
    case "waiting":
      return (data as WidgetData["waiting"] | undefined)?.people.some((person) => person.ticketId)
        ? { label: "all_waiting", href: "/support/inbox" }
        : { label: "all_leads", href: "/leads" };
    case "day":
    case "ahead":
      return { label: `all_${name}`, href: "/calendar" };
    case "stuck":
      return { label: "all_stuck", href: "/deals" };
    case "week":
    case "cash":
      return { label: `all_${name}`, href: "/results" };
    case "tasks":
      return { label: "all_tasks", href: "/tasks" };
    case "bot": {
      const website = (data as WidgetData["bot"] | undefined)?.website;
      return website ? { label: "all_bot", href: websitePath(website, "bot") } : null;
    }
    case "offers":
      return { label: "all_offers", href: "/offers" };
    case "match": {
      const home = (data as WidgetData["match"] | undefined)?.home;
      return home ? { label: "all_match", href: `/properties/${home.id}` } : null;
    }
    default:
      return { label: "all_stale", href: "/properties" };
  }
}

const fill = fillText as unknown as (
  t: Translate<typeof today>,
  key: keyof typeof today,
  nodes: Record<string, ReactNode>,
  values?: Record<string, string | number>,
) => ReactNode;

function Thumb({ photo }: { photo?: string | null }) {
  return photo ? (
    // eslint-disable-next-line @next/next/no-img-element -- signed storage addresses change with every request
    <img className="v-thumb" src={photo} alt="" width={44} height={44} />
  ) : (
    <span className="v-thumb t-nophoto" aria-hidden>
      <House size={20} />
    </span>
  );
}

function Setup({ data }: Shows<"setup">) {
  const t = useT("today");
  const next = data.steps.find((step) => !step.done)?.id;
  const href: Record<Step, string> = {
    import: "/import",
    hours: "/settings/hours",
    calendar: "/settings/calendars",
    chat: data.website ? websitePath(data.website, "widget") : "/support/websites",
    invite: "/settings/people",
  };
  return (
    <>
      <p className="t-lead">
        {t("steps", { count: data.steps.length, done: data.steps.filter((step) => step.done).length })}
        {next === "chat" ? ` ${t("stepsChat")}` : ""}
      </p>
      <ol className="t-steps">
        {data.steps.map(({ id, done }, index) => (
          <li key={id} data-ok={done || undefined}>
            <span className="t-tick" aria-hidden>
              {done ? <Check size={15} strokeWidth={2.4} /> : index + 1}
            </span>
            <div>
              <b>{t(`step_${id}`)}</b>
              <small>{t(done ? "stepDone" : `step_${id}_why`)}</small>
            </div>
            {done ? null : (
              <Link
                className="shell-btn"
                data-size="sm"
                data-variant={id === next ? "primary" : undefined}
                href={href[id]}
                aria-label={`${t(`step_${id}_do`)}: ${t(`step_${id}`)}`}
              >
                {t(`step_${id}_do`)}
              </Link>
            )}
          </li>
        ))}
      </ol>
      {next === "import" ? (
        <p className="t-still">
          <Link className="link" href="/settings/workspace">
            {t("firstExamples")}
          </Link>
        </p>
      ) : null}
    </>
  );
}

function WaitingList({ data, doing }: Shows<"waiting">) {
  const t = useT("today");
  const format = useFormat();
  if (!data.people.length)
    return (
      <p className="t-calm">
        {data.last ? t("nobodyLast", { when: format.dateTime(data.last.at), name: data.last.name }) : t("nobody")}
      </p>
    );
  return (
    <>
      <ul className="t-rows t-wait">
        {data.people.map((person) => (
          <WaitingRow
            key={`${person.type}:${person.id}`}
            person={person}
            photo={person.propertyId ? data.photos[person.propertyId] : null}
            onCall={doing.onCall}
          />
        ))}
      </ul>
      {data.more ? (
        <p className="t-still">
          <Link className="link" href="/leads">
            {t("moreWaiting")}
          </Link>
        </p>
      ) : null}
    </>
  );
}

function WaitingRow({ person, photo, onCall }: { person: Waiting; photo?: string | null; onCall: (person: Waiting) => void }) {
  const t = useT("today");
  const c = useT("common");
  const offers = useOffers();
  const { userId } = useWorkspace();
  const path = `/api/records/${person.slug}/${person.id}`;
  const refresh = [["today"], ["record", person.slug, person.id], ["records", person.slug], ["timeline"]];
  const chat = person.ticketId ? `/support/inbox?ticket=${person.ticketId}` : null;
  const answer = useSave(() => request(path, { method: "PATCH", body: { status: "CONTACTED" } }), {
    done: t("answeredDone", { name: person.name }),
    refresh,
  });
  const take = useSave(() => request(path, { method: "PATCH", body: { assignedToId: userId } }), {
    done: t("tookOver", { name: person.name }),
    refresh,
  });
  const mayLog = person.slug !== null && offers("call:create");
  const actions: RowAction[] = [
    ...(mayLog ? [{ label: t("logCall"), onSelect: () => onCall(person) }] : []),
    ...(person.why.includes("lead") && person.mayEdit ? [{ label: t("answered"), onSelect: () => void answer.run() }] : []),
    ...(person.unassigned && person.mayEdit && offers("assign")
      ? [{ label: t("takeOver"), onSelect: () => void take.run() }]
      : []),
  ];
  const facts = [
    ...person.why.map((reason) => t(`why_${reason}`)),
    ...(person.property ? [t("about", { property: person.property })] : []),
    ...(person.unassigned ? [t("unassigned")] : []),
  ];
  return (
    <li>
      <Thumb photo={photo} />
      <div className="t-main">
        <Link className="t-name" href={person.slug ? `/${person.slug}/${person.id}` : chat!}>
          {person.name}
        </Link>
        <span>{facts.join(", ")}</span>
        {person.message ? <p>{person.message}</p> : null}
      </div>
      <div className="t-side">
        <WaitingTime since={person.since} />
        <span className="v-row">
          {person.phone ? (
            <a
              className="shell-btn"
              data-size="sm"
              data-variant={chat ? undefined : "primary"}
              href={`tel:${person.phone}`}
              title={person.phone}
              aria-label={t("callName", { name: person.name, phone: person.phone })}
              // The dialer opens over the page. Back here, the form to note the result is ready.
              onClick={() => mayLog && onCall(person)}
            >
              {t("call")}
            </a>
          ) : chat ? null : (
            <span className="muted">{t("noPhone")}</span>
          )}
          {chat ? (
            <Link
              className="shell-btn"
              data-size="sm"
              data-variant="primary"
              href={chat}
              aria-label={t("replyName", { name: person.name })}
            >
              {t("reply")}
            </Link>
          ) : null}
          {actions.length ? <RowMenu label={`${c("moreActions")}: ${person.name}`} actions={actions} /> : null}
        </span>
      </div>
    </li>
  );
}

const HOUR = 60;

function Day({ data, doing }: Shows<"day">) {
  const t = useT("today");
  const c = useT("calendar");
  const format = useFormat();
  const locale = useLocale();
  const now = useNow();
  const { timeZone } = useWorkspace();
  const typeOf = (event: EventView) => (event.type ? c(`type_${event.type}`) : event.name);
  const aboutOf = (event: EventView) =>
    event.contacts.length
      ? t("eventWith", { type: typeOf(event), people: event.contacts.map((contact) => contact.name).join(", ") })
      : typeOf(event);
  const placeOf = (event: EventView) => event.property?.name ?? event.place ?? event.name;
  if (!data.events.length)
    return (
      <>
        <p className="t-calm">{t("bookedNone")}</p>
        {data.next ? (
          <div className="t-next">
            <span>{t("next", { when: `${format.day(data.next.startsAt)}, ${format.time(data.next.startsAt)}` })}</span>
            <span className="t-nexthome">
              <Thumb photo={data.next.property ? data.photos[data.next.property.id] : null} />
              <span>
                <button type="button" className="t-name" onClick={() => doing.onOpen(data.next!.id)}>
                  {placeOf(data.next)}
                </button>
                <span className="muted">{aboutOf(data.next)}</span>
              </span>
            </span>
          </div>
        ) : null}
      </>
    );
  /** Minutes since the day began. What runs past midnight ends with the day. */
  const minutes = (at: string) => {
    const local = localTime(new Date(at), timeZone);
    return local.day < data.day ? 0 : local.day > data.day ? 24 * HOUR : local.minutes;
  };
  const nowAt = localTime(new Date(now), timeZone).minutes;
  const from = Math.floor(Math.min(9 * HOUR, ...data.events.map((event) => minutes(event.startsAt))) / HOUR) * HOUR;
  const to = Math.ceil(Math.max(18 * HOUR, ...data.events.map((event) => minutes(event.endsAt))) / HOUR) * HOUR;
  const at = (minute: number) => `${((minute - from) / (to - from)) * 100}%`;
  const every = to - from > 12 * HOUR ? 4 * HOUR : 2 * HOUR;
  const marks = Array.from({ length: Math.ceil((to - from) / every) }, (_, index) => from + index * every);
  const over = (event: EventView) => event.status === "DONE" || Date.parse(event.endsAt) <= now;
  return (
    <Tips>
      <div className="t-line" aria-hidden>
        {marks.map((minute) => (
          <span key={minute} style={{ insetInlineStart: at(minute) }}>
            {format.time(momentOf(data.day, minute, timeZone))}
          </span>
        ))}
        {data.events.map((event) => {
          const [start, end] = [minutes(event.startsAt), minutes(event.endsAt)];
          return (
            <i
              key={event.id}
              data-past={over(event) || undefined}
              style={{ insetInlineStart: at(start), width: `${(Math.max(end - start, 15) / (to - from)) * 100}%` }}
              data-tip={`${t("range", { from: format.time(event.startsAt), to: format.time(event.endsAt) })}|${typeOf(event)}, ${placeOf(event)}`}
            />
          );
        })}
        {nowAt >= from && nowAt <= to ? <em style={{ insetInlineStart: at(nowAt) }} /> : null}
      </div>
      <ul className="t-rows t-day">
        {data.events.map((event) => {
          const past = over(event);
          const left = Math.ceil((Date.parse(event.startsAt) - now) / 60_000);
          const place = placeOf(event);
          const who = event.contacts.find((contact) => data.phones[contact.id]);
          const agents = data.all ? event.agentIds.flatMap((id) => data.names[id] ?? []) : [];
          return (
            <li key={event.id} data-past={past || undefined}>
              <time dateTime={event.startsAt}>{format.time(event.startsAt)}</time>
              <Thumb photo={event.property ? data.photos[event.property.id] : null} />
              <div className="t-main">
                <button type="button" className="t-name" onClick={() => doing.onOpen(event.id)}>
                  {place}
                </button>
                <span>{[aboutOf(event), ...agents].join(", ")}</span>
              </div>
              <div className="t-side">
                {past ? (
                  <>
                    <span className="muted">{t("over")}</span>
                    <button
                      type="button"
                      className="shell-btn"
                      data-size="sm"
                      aria-label={t("addNoteName", { name: place })}
                      onClick={() => doing.onOpen(event.id)}
                    >
                      {t("addNote")}
                    </button>
                  </>
                ) : (
                  <>
                    {left <= HOUR ? (
                      <span className="t-soon">{left > 0 ? t("soon", { time: formatLasted(locale, left) }) : t("running")}</span>
                    ) : null}
                    <span className="v-row">
                      {event.place ? (
                        <a
                          className="shell-btn"
                          data-size="sm"
                          href={mapLink(event.place, navigator.userAgent)}
                          target="_blank"
                          rel="noreferrer"
                          aria-label={t("openMap", { address: event.place })}
                        >
                          <MapPin size={14} aria-hidden />
                          {t("wayThere")}
                        </a>
                      ) : null}
                      {who ? (
                        <a
                          className="shell-btn"
                          data-size="sm"
                          href={`tel:${data.phones[who.id]}`}
                          title={data.phones[who.id]}
                          aria-label={t("callName", { name: who.name, phone: data.phones[who.id]! })}
                        >
                          <Phone size={14} aria-hidden />
                          {t("call")}
                        </a>
                      ) : null}
                    </span>
                  </>
                )}
              </div>
            </li>
          );
        })}
      </ul>
    </Tips>
  );
}

function Stuck({ data }: Shows<"stuck">) {
  const t = useT("today");
  const format = useFormat();
  const top = Math.max(...data.deals.map((deal) => deal.days));
  return (
    <>
      <ul className="t-rows">
        {data.deals.map((deal) => (
          <li key={deal.id}>
            <Thumb photo={deal.propertyId ? data.photos[deal.propertyId] : null} />
            <div className="t-main">
              <Link className="t-name" href={deal.href}>
                {deal.home}
              </Link>
              <span>{[deal.stage.name, ...(deal.client ? [deal.client] : [])].join(", ")}</span>
            </div>
            <div className="t-bar">
              <span className="r-track" aria-hidden>
                {deal.stage.limit ? <em style={{ insetInlineStart: `${(deal.stage.limit / top) * 100}%` }} /> : null}
                <i className="late" style={{ width: `${(deal.days / top) * 100}%` }} />
              </span>
              <small>{t("days", { count: deal.days, limit: deal.stage.limit ?? 0 })}</small>
            </div>
            <span className="num t-sum">{deal.fee === null ? "" : format.money(deal.fee, deal.currency)}</span>
          </li>
        ))}
      </ul>
      {data.more ? (
        <p className="t-still">
          <Link className="link" href="/deals">
            {t("moreDeals", { count: data.more })}
          </Link>
        </p>
      ) : null}
    </>
  );
}

const WHO = ["none", "team", "assistant"] as const;
const TONES = { none: "none", team: "team", assistant: "bot" };

function Week({ data }: Shows<"week">) {
  const t = useT("today");
  const locale = useLocale();
  const top = Math.max(1, ...data.days.map((day) => day.assistant + day.team + day.none));
  const nameOf = (day: string, weekday: "long" | "short") => formatDate(locale, `${day}T12:00:00Z`, { weekday, timeZone: "UTC" });
  const open = data.days.some((day) => day.none);
  return (
    <Tips>
      <p className="t-lead">{fill(t, "wrote", { people: <b>{data.all}</b>, first: <b>{data.first}</b> }, { count: data.all })}</p>
      <Key
        entries={[
          ["bot", t("by_assistant")],
          ["team", t("by_team")],
          ...(open ? [["none", t("by_none")] as [string, string]] : []),
        ]}
      />
      <div className="t-cols">
        {data.days.map((day, index) => {
          const all = day.assistant + day.team + day.none;
          const parts = t("dayTip", { assistant: day.assistant, team: day.team, none: day.none });
          return (
            <div
              key={day.day}
              tabIndex={0}
              role="img"
              aria-label={`${nameOf(day.day, "long")}: ${t("enquiries", { count: all })}, ${parts}`}
              data-tip={`${nameOf(day.day, "long")}|${t("enquiries", { count: all })}|${parts}`}
            >
              <b>{all}</b>
              <span className="t-stack">
                {WHO.filter((who) => day[who]).map((who) => (
                  <i key={who} className={TONES[who]} style={{ height: (day[who] / top) * 84 }} />
                ))}
              </span>
              <small>{index === data.days.length - 1 ? t("todayShort") : nameOf(day.day, "short")}</small>
            </div>
          );
        })}
      </div>
    </Tips>
  );
}

function Tasks({ data }: Shows<"tasks">) {
  const t = useT("today");
  return (
    <>
      <TaskRows tasks={data.tasks} />
      {data.more ? (
        <p className="t-still">
          <Link className="link" href="/tasks">
            {t("moreTasks", { count: data.more })}
          </Link>
        </p>
      ) : null}
    </>
  );
}

function Bot({ data }: Shows<"bot">) {
  const t = useT("today");
  return (
    <>
      {data.all ? (
        <p className="t-lead">
          {fill(t, "botAnswered", { first: <b>{data.answered}</b>, people: data.all }, { count: data.all })}
          {data.viewings ? ` ${t("botBooked", { count: data.viewings })}` : ""}
        </p>
      ) : null}
      {data.unknown.length ? (
        <>
          <p className="t-sub">{t("botUnknown")}</p>
          <ul className="t-ask">
            {data.unknown.map((entry) => (
              <li key={entry.id}>
                <div>
                  <b>{entry.question}</b>
                  <small>
                    {entry.website}, {t("asked", { count: entry.count })}
                  </small>
                </div>
                <Link
                  className="shell-btn"
                  data-size="sm"
                  href={`${websitePath(entry.websiteId, "bot")}?tab=insights`}
                  aria-label={t("addAnswerTo", { question: entry.question })}
                >
                  {t("addAnswer")}
                </Link>
              </li>
            ))}
          </ul>
        </>
      ) : null}
    </>
  );
}

function Offers({ data }: Shows<"offers">) {
  const t = useT("today");
  const c = useT("common");
  const format = useFormat();
  const locale = useLocale();
  const now = useNow();
  return (
    <ul className="t-offers">
      {data.offers.map((offer) => {
        const time = formatWaited(locale, now, offer.expiresAt!);
        return (
          <li key={offer.id} className="t-offer">
            <AddressPlate
              street={offer.property?.name ?? offer.deal.name}
              area={offer.property?.area ?? ""}
              price={
                offer.contact
                  ? t("offerFrom", { amount: format.money(offer.amount, offer.currency), name: offer.contact.name })
                  : format.money(offer.amount, offer.currency)
              }
              photo={offer.property?.photo}
              noPhoto={c("noPhoto")}
              href={`/deals/${offer.deal.id}`}
            />
            <time className="r-late" dateTime={offer.expiresAt!}>
              {time ? t("timeLeft", { time }) : t("timeLeftNone")}
            </time>
          </li>
        );
      })}
    </ul>
  );
}

function Match({ data }: Shows<"match">) {
  const t = useT("today");
  const c = useT("common");
  const format = useFormat();
  const { home, people, mailable } = data;
  return (
    <>
      <AddressPlate
        street={home.name}
        area={home.area ?? ""}
        price={home.price ? format.price(home.price, home.currency, home.purpose) : ""}
        photo={home.photo}
        noPhoto={c("noPhoto")}
        href={`/properties/${home.id}`}
      />
      <p className="t-lead" style={{ marginTop: 12 }}>
        {t("matches", { count: people.length })} {t("mailable", { count: mailable })}
      </p>
      <div className="t-people">
        {people.slice(0, 4).map((name, index) => (
          <Avatar key={index} name={name} />
        ))}
        <span className="sr-only">{format.list(people.slice(0, 4))}</span>
        {people.length > 4 ? <span>{t("andMore", { count: people.length - 4 })}</span> : null}
      </div>
    </>
  );
}

const STATES = ["paid", "owed", "hope"] as const;

function Cash({ data }: Shows<"cash">) {
  const t = useT("today");
  const format = useFormat();
  return data.sums.map((sum) => {
    const all = sum.paid + sum.owed + sum.hope;
    return (
      <div key={sum.currency} className="t-sumup">
        <div className="t-split" aria-hidden>
          {STATES.filter((state) => sum[state]).map((state) => (
            <i key={state} className={state} style={{ width: `${(sum[state] / all) * 100}%` }} />
          ))}
        </div>
        <dl className="t-money">
          {STATES.map((state) => (
            <div key={state}>
              <dt>
                <i className={state} aria-hidden />
                {t(state)}
              </dt>
              <dd className="num">{format.money(sum[state], sum.currency)}</dd>
            </div>
          ))}
        </dl>
      </div>
    );
  });
}

function Ahead({ data }: Shows<"ahead">) {
  const t = useT("today");
  const locale = useLocale();
  const format = useFormat();
  const top = Math.max(1, ...data.days.map((day) => day.count));
  return (
    <ul className="t-ahead">
      {data.days.map(({ day, count }) => (
        <li key={day}>
          <b>{formatDate(locale, `${day}T12:00:00Z`, { weekday: "short", day: "numeric", timeZone: "UTC" })}</b>
          <span className="r-track" aria-hidden>
            <i className="bot" style={{ width: `${(count / top) * 100}%` }} />
          </span>
          <span className="num">{count ? format.number(count) : t("free")}</span>
        </li>
      ))}
    </ul>
  );
}

function Stale({ data }: Shows<"stale">) {
  const t = useT("today");
  return (
    <>
      <ul className="t-rows t-stale">
        {data.homes.map((home) => (
          <li key={home.id}>
            <Thumb photo={home.photo} />
            <div className="t-main">
              <Link className="t-name" href={`/properties/${home.id}`}>
                {home.name}
              </Link>
              <span>{t("unvisited", { count: home.days })}</span>
            </div>
          </li>
        ))}
      </ul>
      {data.more ? <p className="t-still">{t("moreHomes", { count: data.more })}</p> : null}
    </>
  );
}

type Bodies = { [N in Widget]: ComponentType<Shows<N>> };
const EACH: Bodies = {
  ...{ setup: Setup, waiting: WaitingList, day: Day, stuck: Stuck, week: Week, tasks: Tasks },
  ...{ bot: Bot, offers: Offers, match: Match, cash: Cash, ahead: Ahead, stale: Stale },
};
export const BODIES = EACH as unknown as Record<Widget, ComponentType<{ data: unknown; doing: Doing }>>;
