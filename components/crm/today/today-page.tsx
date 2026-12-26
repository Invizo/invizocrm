"use client";

import Link from "next/link";
import { useQueries, type UseQueryResult } from "@tanstack/react-query";
import { ArrowDown, ArrowLeft, ArrowRight, ArrowUp, GripVertical, LayoutDashboard, Plus, X, type LucideIcon } from "lucide-react";
import { useEffect, useRef, useState, type CSSProperties, type DragEvent } from "react";
import { CallForm } from "@/components/crm/calendar/call-form";
import { EventDialog } from "@/components/crm/calendar/event-dialog";
import { EventForm } from "@/components/crm/calendar/event-form";
import { useNow } from "@/components/crm/use-now";
import { useFormat } from "@/components/invizo/layout/workspace-context";
import { Modal } from "@/components/invizo/ui/modal";
import { PageHeader } from "@/components/invizo/ui/page-header";
import { useToast } from "@/components/invizo/ui/toast";
import type { EventView } from "@/lib/calendar/events";
import { request } from "@/lib/http/client";
import { useSave } from "@/lib/http/use-save";
import { useT } from "@/lib/i18n/client";
import type { Waiting } from "@/lib/today/today";
import type { TodayLayout, WidgetData } from "@/lib/today/widget-data";
import { arrange, isFixed, NAMES, STANDARD, type Arrangement, type Column, type Widget } from "@/lib/today/widgets";
import { BODIES, hrefOf, isEmpty, type Doing } from "./widgets";

const COLUMNS = ["main", "side"] as const;
/** People who wait and the visits of the day change while the page is open. The rest may be a minute old. */
const LIVELY: Widget[] = ["waiting", "day"];

type Answer<N extends Widget = Widget> = UseQueryResult<WidgetData[N]>;

/** The working day as widgets. Each one loads, fails and tries again by itself. */
export function TodayPage({ layout }: { layout: TodayLayout }) {
  const t = useT("today");
  const format = useFormat();
  const notify = useToast();
  const now = useNow();
  const [columns, setColumns] = useState<Arrangement>(layout.arrangement);
  const [changing, setChanging] = useState(false);
  const [gallery, setGallery] = useState(false);
  // Dialogs belong to the page: a row that leaves its list must not take a half-written form with it.
  const [calling, setCalling] = useState<Waiting | null>(null);
  const [open, setOpen] = useState<string | null>(null);
  const [editing, setEditing] = useState<EventView | null>(null);
  const [held, setHeld] = useState<Widget | null>(null);
  const [target, setTarget] = useState<{ column: Column; before: Widget | null } | null>(null);
  const board = useRef<HTMLDivElement>(null);
  const focus = useRef<string | null>(null);

  const allowed = new Set(layout.allowed);
  const shown = COLUMNS.flatMap((column) => columns[column].filter((name) => allowed.has(name)));
  const answers = useQueries({
    queries: shown.map((name) => ({
      queryKey: ["today", name],
      queryFn: () => request<WidgetData[Widget]>(`/api/today/${name}`),
      refetchInterval: LIVELY.includes(name) ? 15_000 : 60_000,
      // Coming back from a record that was just answered must not show it as waiting.
      refetchOnMount: "always" as const,
    })),
  });
  const answerOf = <N extends Widget>(name: N) => answers[shown.indexOf(name)] as Answer<N> | undefined;

  const keep = useSave((arrangement: Arrangement | null) =>
    request("/api/today/arrangement", { method: "PATCH", body: { arrangement } }),
  );
  const place = (next: Arrangement) => {
    setColumns(next);
    void keep.run(next);
  };
  const day = answerOf("day")?.data;
  const nameOf = (name: Widget) => t(name === "day" && day?.all ? "w_day_all" : `w_${name}`);
  const visible = (column: Column) => columns[column].filter((name) => allowed.has(name));

  /** Moves a widget before another one of a column, or to its end. */
  const move = (name: Widget, column: Column, before: Widget | null) => {
    if (name === before) return;
    const next = arrange(columns);
    for (const side of COLUMNS) next[side] = next[side].filter((entry) => entry !== name);
    const at = before ? next[column].indexOf(before) : -1;
    next[column].splice(at < 0 ? next[column].length : at, 0, name);
    place(next);
    const list = next[column].filter((entry) => allowed.has(entry));
    notify(t("moved", { name: nameOf(name), place: list.indexOf(name) + 1, count: list.length }));
  };
  const step = (name: Widget, column: Column, by: 1 | -1) => {
    const list = visible(column);
    const at = list.indexOf(name);
    focus.current = `${name}:${by > 0 ? "down" : "up"}`;
    move(name, column, (by > 0 ? list[at + 2] : list[at - 1]) ?? null);
  };
  const across = (name: Widget, column: Column) => {
    const other: Column = column === "main" ? "side" : "main";
    focus.current = `${name}:across`;
    move(name, other, visible(other)[0] ?? null);
  };
  const remove = (name: Widget) => {
    const next = arrange(columns);
    for (const side of COLUMNS) next[side] = next[side].filter((entry) => entry !== name);
    focus.current = "add";
    place(next);
    notify(t("removed", { name: nameOf(name) }));
  };
  const add = (name: Widget) => {
    const next = arrange(columns);
    next.side.push(name);
    place(next);
    notify(t("added", { name: nameOf(name) }));
  };

  // A widget that moved is drawn anew elsewhere, so the button that moved it gets the focus back. At the end of a list
  // that button is off, then the one beside it does.
  useEffect(() => {
    if (!focus.current) return;
    const [name, tool] = focus.current.split(":");
    focus.current = null;
    const wanted = tool ? board.current?.querySelector<HTMLButtonElement>(`[data-w="${name}"] [data-tool="${tool}"]`) : null;
    const found = wanted?.disabled
      ? board.current?.querySelector<HTMLButtonElement>(`[data-w="${name}"] [data-tool]:not(:disabled)`)
      : (wanted ?? document.getElementById("today-add"));
    found?.focus();
  }, [columns]);

  const fresh = allowed.has("setup") && answerOf("setup")?.data !== null;
  const waiting = answerOf("waiting")?.data?.people.length ?? 0;
  const visits = day?.events.filter((event) => event.status !== "DONE" && Date.parse(event.endsAt) > now).length ?? 0;
  const tasks = answerOf("tasks")?.data;
  const due = tasks ? tasks.tasks.length + tasks.more : 0;
  const facts = [
    ...(waiting ? [t("line_waiting", { count: waiting })] : []),
    ...(visits ? [t("line_visits", { count: visits })] : []),
    ...(due ? [t("line_tasks", { count: due })] : []),
  ];
  const known = answers.every((answer) => answer.data !== undefined);
  const line = facts.join(", ") || (fresh ? t("line_fresh") : known ? t("line_quiet") : "");

  const steppedBack = (name: Widget) => {
    const data = answerOf(name)?.data;
    return !changing && data !== undefined && isEmpty(name, data, fresh);
  };
  const still = shown.filter((name) => name !== "setup" && steppedBack(name));
  const one = !changing && visible("side").every(steppedBack);

  const doing: Doing = { onCall: setCalling, onOpen: setOpen, fresh };
  const drag = (name: Widget) => ({
    draggable: true,
    onDragStart: (event: DragEvent) => {
      event.dataTransfer.effectAllowed = "move";
      event.dataTransfer.setData("text/plain", name);
      setHeld(name);
    },
    onDragEnd: () => {
      setHeld(null);
      setTarget(null);
    },
  });
  const over = (event: DragEvent<HTMLElement>, column: Column) => {
    if (!held) return;
    event.preventDefault();
    const cards = [...event.currentTarget.querySelectorAll<HTMLElement>(":scope > .t-w")];
    const next = cards.find((card) => {
      const box = card.getBoundingClientRect();
      return event.clientY < box.top + box.height / 2;
    });
    const before = (next?.dataset.w as Widget | undefined) ?? null;
    if (target?.column !== column || target.before !== before) setTarget({ column, before });
  };
  const drop = (event: DragEvent) => {
    event.preventDefault();
    if (held && target) move(held, target.column, target.before);
    setHeld(null);
    setTarget(null);
  };

  return (
    <div className="crm-page t-page">
      <PageHeader
        title={t("title")}
        subtitle={
          <span className="t-when">
            <span suppressHydrationWarning>{format.day(new Date(now))}</span>
            <b role="status">{line}</b>
          </span>
        }
        actions={
          changing ? (
            <>
              <button type="button" className="shell-btn" id="today-add" onClick={() => setGallery(true)}>
                <Plus size={16} aria-hidden />
                {t("addWidget")}
              </button>
              <button
                type="button"
                className="shell-btn"
                onClick={() => {
                  setColumns(STANDARD);
                  void keep.run(null);
                  notify(t("standardBack"));
                }}
              >
                {t("standard")}
              </button>
              <button type="button" className="shell-btn" data-variant="primary" onClick={() => setChanging(false)}>
                {t("done")}
              </button>
            </>
          ) : (
            <>
              <button type="button" className="shell-btn" onClick={() => setChanging(true)}>
                <LayoutDashboard size={16} aria-hidden />
                {t("change")}
              </button>
              {layout.mayAddLead ? (
                <Link className="shell-btn" data-variant="primary" href="/leads?new=1">
                  <Plus size={16} aria-hidden />
                  {t("addLead")}
                </Link>
              ) : null}
            </>
          )
        }
      />
      <div className="t-grid" ref={board} data-one={one || undefined}>
        {COLUMNS.map((column, side) => {
          const list = visible(column).filter((name) => !steppedBack(name));
          return (
            <div
              key={column}
              className="t-col"
              data-end={(changing && target?.column === column && !target.before) || undefined}
              onDragOver={changing ? (event) => over(event, column) : undefined}
              onDrop={changing ? drop : undefined}
            >
              {list.map((name, at) => (
                <section
                  key={name}
                  className="ui-card t-w"
                  data-w={name}
                  aria-labelledby={`today-${name}`}
                  style={{ "--at": at * 2 + side } as CSSProperties}
                  data-held={held === name || undefined}
                  data-before={target?.before === name || undefined}
                  {...(changing ? drag(name) : {})}
                >
                  <header>
                    {changing ? (
                      <span className="t-grip" aria-hidden>
                        <GripVertical size={16} />
                      </span>
                    ) : null}
                    <h2 id={`today-${name}`}>{nameOf(name)}</h2>
                    {changing ? (
                      <div className="t-tools">
                        <Tool
                          id="up"
                          icon={ArrowUp}
                          label={t("up", { name: nameOf(name) })}
                          off={at === 0}
                          run={() => step(name, column, -1)}
                        />
                        <Tool
                          id="down"
                          icon={ArrowDown}
                          label={t("down", { name: nameOf(name) })}
                          off={at === list.length - 1}
                          run={() => step(name, column, 1)}
                        />
                        <Tool
                          id="across"
                          icon={side ? ArrowLeft : ArrowRight}
                          label={t("across", { name: nameOf(name) })}
                          run={() => across(name, column)}
                        />
                        {isFixed(name) ? null : (
                          <Tool id="remove" icon={X} label={t("remove", { name: nameOf(name) })} run={() => remove(name)} />
                        )}
                      </div>
                    ) : (
                      <All name={name} data={answerOf(name)?.data} title={nameOf(name)} />
                    )}
                  </header>
                  <div className="t-body" inert={changing}>
                    <Body name={name} answer={answerOf(name)} doing={doing} />
                  </div>
                </section>
              ))}
            </div>
          );
        })}
      </div>
      {still.length ? (
        <p className="t-still">{t(fresh ? "stillFresh" : "still", { names: format.list(still.map(nameOf)) })}</p>
      ) : null}
      {gallery ? (
        <Gallery
          names={NAMES.filter((name) => name !== "setup" && allowed.has(name) && !shown.includes(name))}
          nameOf={nameOf}
          onAdd={add}
          onClose={() => setGallery(false)}
        />
      ) : null}
      {calling ? (
        <CallForm
          record={calling}
          phone={calling.phone ?? undefined}
          taskId={calling.taskId ?? undefined}
          onClose={() => setCalling(null)}
        />
      ) : null}
      {open ? (
        <EventDialog
          id={open}
          onClose={() => setOpen(null)}
          onEdit={(event) => {
            setOpen(null);
            setEditing(event);
          }}
        />
      ) : null}
      {editing ? <EventForm event={editing} onClose={() => setEditing(null)} /> : null}
    </div>
  );
}

function Tool({
  id,
  icon: Icon,
  label,
  off,
  run,
}: {
  id: string;
  icon: LucideIcon;
  label: string;
  off?: boolean;
  run: () => void;
}) {
  return (
    <button
      type="button"
      className="shell-icon-btn"
      data-variant="ghost"
      data-tool={id}
      aria-label={label}
      title={label}
      disabled={off}
      onClick={run}
    >
      <Icon size={16} aria-hidden />
    </button>
  );
}

function All({ name, data, title }: { name: Widget; data: WidgetData[Widget] | undefined; title: string }) {
  const t = useT("today");
  const all = hrefOf(name, data);
  if (!all) return null;
  return (
    <Link className="t-more" href={all.href} aria-label={`${t(all.label)}: ${title}`}>
      {t(all.label)}
    </Link>
  );
}

function Body<N extends Widget>({ name, answer, doing }: { name: N; answer: Answer<N> | undefined; doing: Doing }) {
  const t = useT("today");
  const c = useT("common");
  const data = answer?.data;
  if (data === undefined)
    return answer?.isError ? (
      <p className="t-calm" role="alert">
        {t("failed")}{" "}
        <button type="button" className="link" onClick={() => void answer.refetch()}>
          {c("retry")}
        </button>
      </p>
    ) : (
      <div role="status">
        <span className="sr-only">{c("loading")}</span>
        <span className="ui-skeleton" aria-hidden style={{ display: "block", height: 44 }} />
      </div>
    );
  if (data === null) return <p className="t-calm">{t("calm")}</p>;
  const Show = BODIES[name as Widget];
  return <Show data={data} doing={doing} />;
}

function Gallery({
  names,
  nameOf,
  onAdd,
  onClose,
}: {
  names: Widget[];
  nameOf: (name: Widget) => string;
  onAdd: (name: Widget) => void;
  onClose: () => void;
}) {
  const t = useT("today");
  return (
    <Modal title={t("addWidget")} onClose={onClose} maxWidth={520}>
      {names.length ? (
        <ul className="t-gallery">
          {names.map((name) => (
            <li key={name}>
              <div>
                <b>{nameOf(name)}</b>
                <small>{t(`about_${name}`)}</small>
              </div>
              <button
                type="button"
                className="shell-btn"
                data-size="sm"
                aria-label={t("addNamed", { name: nameOf(name) })}
                onClick={() => onAdd(name)}
              >
                {t("add")}
              </button>
            </li>
          ))}
        </ul>
      ) : (
        <p className="t-calm">{t("allAdded")}</p>
      )}
    </Modal>
  );
}
