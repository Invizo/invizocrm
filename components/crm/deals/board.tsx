"use client";

import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useEffect, useMemo, useRef, useState } from "react";
import { AddressPlate } from "@/components/crm/address-plate";
import { ClosingDialog } from "@/components/crm/deals/closing-dialog";
import { amountOf, DEAL_KEYS, StageTime, useDay, usePipelines } from "@/components/crm/deals/shared";
import { useColleagues } from "@/components/crm/records/shared";
import { useFormat } from "@/components/invizo/layout/workspace-context";
import { EmptyState } from "@/components/invizo/ui/empty-state";
import { LoadError } from "@/components/invizo/ui/load-error";
import { RowMenu } from "@/components/invizo/ui/row-menu";
import { useToast } from "@/components/invizo/ui/toast";
import type { Board, BoardCard, StageSum } from "@/lib/deals/deals";
import { messageOf, request } from "@/lib/http/client";
import { useT } from "@/lib/i18n/client";

type Stage = StageSum["stage"];

/** The deals of one pipeline by stage. What has waited longest in its stage stands on top. */
export function DealBoard({
  pipelineId,
  query,
  filtered,
  add,
  onRest,
}: {
  /** The pipeline from the address, or the first one in use. */
  pipelineId: string | null;
  /** The filters of the list, without what the board decides itself. */
  query: string;
  filtered: boolean;
  /** Button for a new deal, when this person may add one. */
  add: React.ReactNode;
  /** Shows a stage as a list, for a stage with more deals than the board draws. */
  onRest: (pipelineId: string, stageId: string) => void;
}) {
  const t = useT("deals");
  const r = useT("records");
  const c = useT("common");
  const format = useFormat();
  const notify = useToast();
  const client = useQueryClient();
  const pipelines = usePipelines();
  const colleagues = useColleagues();
  const names = useMemo(() => new Map(colleagues.data?.people.map((person) => [person.id, person.name])), [colleagues.data]);
  const id = pipelineId ?? pipelines.data?.pipelines[0]?.id;
  const key = ["board", id, query];
  const board = useQuery({
    queryKey: key,
    queryFn: () => request<Board>(`/api/deals/board?${query}${query ? "&" : ""}pipeline=${id}`),
    enabled: Boolean(id),
    placeholderData: (before, last) => (last?.queryKey[1] === id ? before : undefined),
  });
  const [dragging, setDragging] = useState<BoardCard | null>(null);
  const [over, setOver] = useState<string | null>(null);
  const [closing, setClosing] = useState<{ card: BoardCard; stage: Stage } | null>(null);
  const region = useRef<HTMLDivElement>(null);
  // A card moved with the keyboard is drawn anew in its other column: focus goes with it.
  const follow = useRef<string | null>(null);
  useEffect(() => {
    if (!follow.current || closing) return;
    const button = region.current?.querySelector<HTMLElement>(`[data-deal="${follow.current}"] [aria-haspopup]`);
    if (button && document.activeElement !== button) button.focus();
  }, [board.data, closing]);
  const move = useMutation({
    mutationFn: ({ card, stage }: { card: BoardCard; stage: Stage }) =>
      request(`/api/deals/${card.id}/move`, { body: { stageId: stage.id } }),
    onMutate: async ({ card, stage }) => {
      await client.cancelQueries({ queryKey: ["board"] });
      const before = client.getQueryData<Board>(key);
      client.setQueryData<Board>(key, (now) => now && withMoved(now, card, stage));
      return { before };
    },
    onSuccess: (_, { card, stage }) => notify(t("moved", { name: card.name, stage: stage.name })),
    onError: (error, { card }, context) => {
      client.setQueryData(key, context?.before);
      notify(t("notMoved", { name: card.name, stage: card.stage!.name, why: messageOf(error) }), "error");
    },
    onSettled: () => Promise.all(DEAL_KEYS.map((queryKey) => client.invalidateQueries({ queryKey }))),
  });
  const send = (card: BoardCard, stage: Stage, keyboard: boolean) => {
    follow.current = keyboard ? card.id : null;
    if (stage.outcome === "OPEN") move.mutate({ card, stage });
    else setClosing({ card, stage });
  };
  if (pipelines.isError || board.isError)
    return (
      <LoadError
        message={`${c("loadFailed", { what: t("board") })} ${c("loadFailedWhy")}`}
        onRetry={() => void (pipelines.isError ? pipelines : board).refetch()}
      />
    );
  if (!board.data) return <p role="status">{c("loading")}</p>;
  const { columns } = board.data;
  if (!columns.some((column) => column.count))
    return filtered ? (
      <EmptyState title={r("filteredTitle")} body={r("filteredBody")} />
    ) : (
      <EmptyState title={t("boardEmptyTitle")} body={t(add ? "boardEmptyBody" : "boardEmptyBodyRead")} action={add} />
    );
  return (
    <>
      <div ref={region} className="board" role="group" aria-label={t("board")} aria-busy={board.isFetching}>
        {columns.map(({ stage, pipeline, count, sums, deals }) => {
          const may = dragging !== null && dragging.stage?.id !== stage.id;
          return (
            <section
              key={stage.id}
              className="board-column"
              aria-label={stage.name}
              data-over={may && over === stage.id ? "" : undefined}
              onDragOver={(event) => {
                if (!may) return;
                event.preventDefault();
                event.dataTransfer.dropEffect = "move";
                setOver(stage.id);
              }}
              onDragLeave={(event) => {
                if (!event.currentTarget.contains(event.relatedTarget as Node | null)) setOver(null);
              }}
              onDrop={(event) => {
                if (!may) return;
                event.preventDefault();
                setOver(null);
                setDragging(null);
                send(dragging, stage, false);
              }}
            >
              <div className="board-head">
                <h2>{stage.name}</h2>
                <span className="muted num">{t("dealCount", { count })}</span>
                {sums.map((sum) => (
                  <span key={sum.currency} className="num">
                    {format.money(sum.total, sum.currency)}
                  </span>
                ))}
              </div>
              <ul>
                {deals.map((card) => (
                  <li
                    key={card.id}
                    className="deal-card"
                    data-deal={card.id}
                    data-dragging={dragging?.id === card.id ? "" : undefined}
                    draggable={card.can.edit}
                    onDragStart={(event) => {
                      const box = event.currentTarget.getBoundingClientRect();
                      event.dataTransfer.clearData();
                      event.dataTransfer.setData("text/plain", card.name);
                      event.dataTransfer.effectAllowed = "move";
                      // The whole card, not the link inside it that the pointer was on.
                      event.dataTransfer.setDragImage(event.currentTarget, event.clientX - box.left, event.clientY - box.top);
                      // Redrawing the card before the browser took its picture ends the drag.
                      window.setTimeout(() => setDragging(card));
                    }}
                    onDragEnd={() => {
                      setDragging(null);
                      setOver(null);
                    }}
                  >
                    <AddressPlate
                      street={card.property?.name ?? card.name}
                      area={card.property?.area ?? ""}
                      price={amountOf(card) ? format.money(String(amountOf(card)), card.currency) : t("noValue")}
                      photo={card.photo}
                      noPhoto={card.property ? c("noPhoto") : t("noProperty")}
                      href={`/deals/${card.id}`}
                    />
                    <span className="deal-card-facts">
                      <span>
                        {[card.contactName, card.assignedToId ? names.get(card.assignedToId) : r("nobody")]
                          .filter(Boolean)
                          .join(", ")}
                      </span>
                      {stage.outcome === "OPEN" ? <StageTime stage={card.stage!} /> : <Closed card={card} />}
                    </span>
                    {card.can.edit ? (
                      <RowMenu
                        label={t("moveDeal", { name: card.name })}
                        actions={columns
                          .filter((other) => other.stage.id !== stage.id)
                          .map((other) => ({
                            label: t("moveTo", { stage: other.stage.name }),
                            onSelect: () => send(card, other.stage, true),
                          }))}
                      />
                    ) : null}
                  </li>
                ))}
              </ul>
              {count > deals.length ? (
                <button type="button" className="shell-btn" onClick={() => onRest(pipeline.id, stage.id)}>
                  {t("showAll", { count })}
                </button>
              ) : null}
            </section>
          );
        })}
      </div>
      {closing ? <ClosingDialog deal={closing.card} stage={closing.stage} onClose={() => setClosing(null)} /> : null}
    </>
  );
}

function Closed({ card }: { card: BoardCard }) {
  const t = useT("deals");
  const dayOf = useDay();
  const { closedOn, lostReason } = card.values;
  const day = closedOn ? dayOf(String(closedOn)) : null;
  return (
    <span className="muted">
      {lostReason ? t("lostBecause", { reason: String(lostReason) }) : day ? t("closedOnDay", { day }) : null}
    </span>
  );
}

/** The board as it will be, shown while the move is being saved. */
function withMoved(board: Board, card: BoardCard, to: Stage): Board {
  const value = Number(amountOf(card) ?? 0);
  const currency = card.currency ?? "";
  const count = (column: Board["columns"][number], sign: 1 | -1) => {
    const known = column.sums.some((sum) => sum.currency === currency);
    const sums = known || !value ? column.sums : [...column.sums, { currency, total: "0", weighted: "0" }];
    return {
      ...column,
      count: column.count + sign,
      sums: sums
        .map((sum) => (sum.currency === currency ? { ...sum, total: String(Number(sum.total) + sign * value) } : sum))
        .filter((sum) => Number(sum.total) !== 0),
    };
  };
  return {
    columns: board.columns.map((column) => {
      if (column.stage.id === card.stage?.id)
        return { ...count(column, -1), deals: column.deals.filter((other) => other.id !== card.id) };
      if (column.stage.id !== to.id) return column;
      const stage = { ...card.stage!, id: to.id, name: to.name, outcome: to.outcome, days: 0, stuck: false };
      return { ...count(column, 1), deals: [...column.deals, { ...card, stage }] };
    }),
  };
}
