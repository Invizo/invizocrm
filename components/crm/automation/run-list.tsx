"use client";

import Link from "next/link";
import { usePathname, useRouter, useSearchParams } from "next/navigation";
import { useInfiniteQuery, useQuery } from "@tanstack/react-query";
import { Ban, Check, X } from "lucide-react";
import { Sentence } from "@/components/crm/automation/rule-list";
import { RUNS, useRuleTexts } from "@/components/crm/automation/words";
import { useFormat } from "@/components/invizo/layout/workspace-context";
import { EmptyState } from "@/components/invizo/ui/empty-state";
import { Modal } from "@/components/invizo/ui/modal";
import { QueryState } from "@/components/invizo/ui/query-state";
import { StatusPill, type StatusTone } from "@/components/invizo/ui/status-pill";
import { TableBox } from "@/components/invizo/ui/table-box";
import { factLabel, resultWords, stepWords, valueLabel } from "@/lib/automation/sentence";
import type { AutomationView, RunView } from "@/lib/automation/store";
import type { RuleNames, RuleType, StepResult } from "@/lib/automation/types";
import { request } from "@/lib/http/client";
import { useSave } from "@/lib/http/use-save";
import { useT } from "@/lib/i18n/client";

const TONES: Record<RunView["state"], StatusTone> = { WAITING: "info", DONE: "success", FAILED: "danger", STOPPED: "neutral" };

function RunState({ run }: { run: RunView }) {
  const t = useT("automation");
  const format = useFormat();
  const waits = run.state === "WAITING" && run.shape.steps[run.step - 1]?.do === "wait";
  const skipped = run.state === "DONE" && run.skipped;
  return (
    <StatusPill tone={skipped ? "warning" : TONES[run.state]}>
      {waits ? t("state_waits", { date: format.dateTime(run.dueAt) }) : t(skipped ? "state_skipped" : `state_${run.state}`)}
    </StatusPill>
  );
}

const MARKS = { done: Check, skipped: Ban, failed: X };
/** What each step did, or would do in a trial. */
export function Outcomes({
  results,
  names,
  type,
  trial,
}: {
  results: StepResult[];
  names: RuleNames;
  type: RuleType;
  trial?: boolean;
}) {
  const texts = useRuleTexts();
  return (
    <ul className="rule-outcomes">
      {results.map((result, i) => {
        const Mark = MARKS[result.state];
        return (
          <li key={i} data-state={result.state}>
            <Mark size={16} aria-hidden="true" />
            <span>{resultWords(texts, names, type, result, trial)}</span>
          </li>
        );
      })}
    </ul>
  );
}

export function RunList({ view, ruleId }: { view: AutomationView; ruleId: string | null }) {
  const t = useT("automation");
  const format = useFormat();
  const query = useInfiniteQuery({
    queryKey: [...RUNS, ruleId],
    queryFn: ({ pageParam }) => {
      const find = new URLSearchParams({ ...(ruleId && { rule: ruleId }), ...(pageParam && { before: pageParam }) });
      return request<{ runs: RunView[]; more: boolean }>(`/api/automation/runs?${find}`);
    },
    initialPageParam: "",
    getNextPageParam: (last) => (last.more ? last.runs.at(-1)?.createdAt : undefined),
  });
  const rule = view.rules.find((entry) => entry.id === ruleId);
  const keep = ruleId ? `&rule=${ruleId}` : "";
  return (
    <>
      {rule ? (
        <p style={{ margin: 0 }}>
          {t("runsOf", { name: rule.name })}{" "}
          <Link className="link" href="/settings/automation?tab=runs">
            {t("allRuns")}
          </Link>
        </p>
      ) : null}
      <QueryState query={query} what={t("runs")}>
        {({ pages }) => {
          const runs = pages.flatMap((page) => page.runs);
          return runs.length ? (
            <TableBox>
              <table className="shell-table crm-table">
                <thead>
                  <tr>
                    <th scope="col">{t("runWhen")}</th>
                    <th scope="col">{t("runRule")}</th>
                    <th scope="col">{t("runRecord")}</th>
                    <th scope="col">{t("runResult")}</th>
                  </tr>
                </thead>
                <tbody>
                  {runs.map((run) => (
                    <tr key={run.id}>
                      <td data-main>
                        <Link className="link" scroll={false} href={`/settings/automation?tab=runs${keep}&run=${run.id}`}>
                          {format.dateTime(run.createdAt)}
                        </Link>
                      </td>
                      <td data-label={t("runRule")}>{run.ruleName}</td>
                      <td data-label={t("runRecord")}>{run.recordLabel}</td>
                      <td data-label={t("runResult")}>
                        <RunState run={run} />
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </TableBox>
          ) : (
            <EmptyState title={t("runsEmpty")} body={t("runsEmptyBody")} />
          );
        }}
      </QueryState>
      {query.hasNextPage ? (
        <div>
          <button type="button" className="shell-btn" disabled={query.isFetching} onClick={() => void query.fetchNextPage()}>
            {t("older")}
          </button>
        </div>
      ) : null}
      <p className="muted" style={{ margin: 0 }}>
        {t("runsNote")}
      </p>
    </>
  );
}

export function RunDialog({ id, names }: { id: string; names: RuleNames }) {
  const t = useT("automation");
  const router = useRouter();
  const path = usePathname();
  const find = useSearchParams();
  const query = useQuery({ queryKey: [...RUNS, "one", id], queryFn: () => request<RunView>(`/api/automation/runs/${id}`) });
  const close = () => {
    const rest = new URLSearchParams(find);
    rest.delete("run");
    rest.set("tab", "runs");
    router.replace(`${path}?${rest}`, { scroll: false });
  };
  return (
    <Modal title={query.data ? t("runTitle", { name: query.data.ruleName }) : t("runs")} onClose={close}>
      <QueryState query={query} what={t("runs")}>
        {(run) => <Run run={run} names={names} />}
      </QueryState>
    </Modal>
  );
}

function Run({ run, names }: { run: RunView; names: RuleNames }) {
  const t = useT("automation");
  const texts = useRuleTexts();
  const format = useFormat();
  const retry = useSave(() => request(`/api/automation/runs/${run.id}`, { method: "POST" }), {
    done: t("retried"),
    refresh: [RUNS],
  });
  const { cause } = run;
  const by = cause.by ?? "";
  const words = () => {
    if (cause.on === "changed" && cause.field)
      return t("cause_changedField", {
        by,
        field: factLabel(texts, run.recordType, cause.field),
        value: cause.to ? valueLabel(texts, names, run.recordType, cause.field, cause.to) : "…",
      });
    return t(`cause_${cause.on}`, { by, date: format.dateTime(cause.at) });
  };
  const left = run.state === "WAITING" || run.state === "FAILED" ? run.shape.steps.slice(run.step) : [];
  return (
    <div className="ui-form">
      <p className="rule-sentence">
        <Sentence shape={run.shape} names={names} />
      </p>
      <dl className="crm-facts">
        <dt>{t("runStarted")}</dt>
        <dd>{format.dateTime(run.createdAt)}</dd>
        <dt>{t("runCause")}</dt>
        <dd>{words()}</dd>
        <dt>{t("runRecord")}</dt>
        <dd>
          {run.href ? (
            <Link className="link" href={run.href}>
              {run.recordLabel}
            </Link>
          ) : (
            run.recordLabel
          )}
        </dd>
        <dt>{t("runVersion")}</dt>
        <dd className="num">{run.version}</dd>
        <dt>{t("runResult")}</dt>
        <dd>
          <RunState run={run} />
        </dd>
      </dl>
      <div>
        <h3 className="ui-label">{t("runSteps")}</h3>
        {run.results.length ? (
          <Outcomes results={run.results} names={names} type={run.recordType} />
        ) : (
          <p className="muted">{t("runNothing")}</p>
        )}
      </div>
      {left.length ? (
        <div>
          <h3 className="ui-label">{t("runLeft")}</h3>
          <ul className="rule-outcomes">
            {left.map((step, i) => (
              <li key={i}>
                <span>{stepWords(texts, names, run.recordType, step)}</span>
              </li>
            ))}
          </ul>
        </div>
      ) : null}
      <div className="ui-actions" data-align="end">
        <Link className="shell-btn" href={`/settings/automation?rule=${run.ruleId}`}>
          {t("openRule")}
        </Link>
        {run.state === "FAILED" ? (
          <button
            type="button"
            className="shell-btn"
            data-variant="primary"
            disabled={retry.busy}
            onClick={() => void retry.run()}
          >
            {t("retry")}
          </button>
        ) : null}
      </div>
    </div>
  );
}
