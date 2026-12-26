"use client";

import { useEffect, useRef, useState } from "react";
import { useAnswerWords, useLists } from "@/components/crm/results/parts";
import { along } from "@/components/crm/results/scale";
import { useFormat } from "@/components/invizo/layout/workspace-context";
import type { Enquiry } from "@/lib/results/enquiries";
import { BANDS } from "@/lib/results/figures";

/** From this many on, single dots can no longer be told apart and a column is drawn as a bar. */
const DOTS = 1500;
const HIGH = 150;

/**
 * One dot for each answer, those with nearly the same waiting time on top of each other. The figures below it open the
 * same answers as lists, so the picture itself is not read out.
 */
export function Swarm({ list }: { list: Enquiry[] }) {
  const { open } = useLists();
  const answered = useAnswerWords();
  const format = useFormat();
  const box = useRef<HTMLDivElement>(null);
  const [width, setWidth] = useState(600);
  useEffect(() => {
    const observer = new ResizeObserver(([entry]) => setWidth(entry.contentRect.width));
    observer.observe(box.current!);
    return () => observer.disconnect();
  }, []);
  const count = Math.max(20, Math.floor(width / 9));
  const columns = new Map<number, Enquiry[]>();
  for (const entry of [...list].sort((a, b) => a.by!.localeCompare(b.by!))) {
    const column = Math.min(count - 1, Math.floor((along(entry.wait!) / 100) * count));
    columns.set(column, [...(columns.get(column) ?? []), entry]);
  }
  const tallest = Math.max(1, ...[...columns.values()].map((column) => column.length));
  const step = Math.min(9, HIGH / tallest);
  const left = (column: number) => `${((column + 0.5) / count) * 100}%`;
  const tone = (by: Enquiry["by"]) => (by === "assistant" ? "bot" : "team");
  return (
    <div ref={box} className="r-swarm" aria-hidden style={{ height: Math.max(30, tallest * step + 10) }}>
      {BANDS.slice(1).map(([from]) => (
        <span key={from} style={{ left: `${along(from)}%` }} />
      ))}
      {[...columns].flatMap(([column, entries]) =>
        list.length > DOTS
          ? (["assistant", "team"] as const).map((by) => {
              const part = entries.filter((entry) => entry.by === by).length;
              const below = by === "team" ? entries.length - part : 0;
              return part ? (
                <i
                  key={`${column}:${by}`}
                  className={`${tone(by)} bar`}
                  style={{ left: left(column), bottom: below * step, height: Math.max(1, part * step) }}
                />
              ) : null;
            })
          : entries.map((entry, index) => (
              <i
                key={entry.id}
                className={tone(entry.by)}
                style={{ left: left(column), bottom: index * step + 1 }}
                data-tip={`${entry.name}|${answered(entry)}|${format.dateTime(entry.at)}`}
                onClick={() => open({ kind: "enquiry", list: [entry], title: entry.name })}
              />
            )),
      )}
    </div>
  );
}
