"use client";

import { useSearchParams } from "next/navigation";
import { useQuery } from "@tanstack/react-query";
import type { KeyboardEvent } from "react";
import { DealsView } from "@/components/crm/results/deals-view";
import { EnquiriesView } from "@/components/crm/results/enquiries-view";
import { ListProvider, useWords } from "@/components/crm/results/parts";
import { SummaryButton } from "@/components/crm/results/summary-button";
import { TeamView } from "@/components/crm/results/team-view";
import { useWorkspace } from "@/components/invizo/layout/workspace-context";
import { PageHeader } from "@/components/invizo/ui/page-header";
import { QueryState } from "@/components/invizo/ui/query-state";
import { request } from "@/lib/http/client";
import { useT } from "@/lib/i18n/client";
import type { DealResults } from "@/lib/results/deals";
import { PERIODS, type Period } from "@/lib/results/periods";
import type { Common, EnquiryResults } from "@/lib/results/results";

const VIEWS = ["enquiries", "deals", "team"] as const;
type View = (typeof VIEWS)[number];

const oneOf = <T extends string>(allowed: readonly T[], value: string | null): T =>
  allowed.find((entry) => entry === value) ?? allowed[0];

/** What came in, how it was answered and what became of it. The address keeps the choice, so a view can be shared. */
export function ResultsPage() {
  const t = useT("results");
  const params = useSearchParams();
  const view = oneOf(VIEWS, params.get("view"));
  const period = oneOf(PERIODS, params.get("period"));
  const agent = params.get("agent") ?? "all";
  const branch = params.get("branch") ?? "all";
  const { branches } = useWorkspace();
  const choose = (change: Record<string, string>) => {
    const next = new URLSearchParams({ view, period, agent, branch, ...change });
    window.history.replaceState(null, "", `/results?${next}`);
  };
  const query = `period=${period}&agent=${encodeURIComponent(agent)}&branch=${encodeURIComponent(branch)}`;
  const options = { refetchInterval: 60_000, placeholderData: <T,>(previous: T | undefined) => previous };
  const enquiries = useQuery({
    ...options,
    queryKey: ["results", "enquiries", query],
    queryFn: () => request<EnquiryResults>(`/api/results/enquiries?${query}`),
  });
  const deals = useQuery({
    ...options,
    queryKey: ["results", "deals", query],
    queryFn: () => request<Common & DealResults>(`/api/results/deals?${query}`),
    enabled: view !== "enquiries",
  });
  const known: Common | undefined = enquiries.data ?? deals.data;

  return (
    <div className="crm-page">
      <div className="r-page">
        <PageHeader
          title={t("title")}
          subtitle={<Subtitle period={period} known={known} />}
          actions={
            <div className="r-filters">
              <select
                className="shell-select"
                aria-label={t("period")}
                value={period}
                onChange={(event) => choose({ period: event.target.value })}
              >
                {PERIODS.map((entry) => (
                  <option key={entry} value={entry}>
                    {t(`period_${entry}`)}
                  </option>
                ))}
              </select>
              {branches.length ? (
                <select
                  className="shell-select"
                  aria-label={t("branch")}
                  value={branch}
                  onChange={(event) => choose({ branch: event.target.value })}
                >
                  <option value="all">{t("allBranches")}</option>
                  {branches.map((entry) => (
                    <option key={entry.id} value={entry.id}>
                      {entry.name}
                    </option>
                  ))}
                </select>
              ) : null}
              {known && !known.own ? (
                <select
                  className="shell-select"
                  aria-label={t("agent")}
                  value={agent}
                  onChange={(event) => choose({ agent: event.target.value })}
                >
                  <option value="all">{t("wholeTeam")}</option>
                  {known.people.map((person) => (
                    <option key={person.id} value={person.id}>
                      {person.name}
                    </option>
                  ))}
                </select>
              ) : null}
              {enquiries.data?.mayChange ? <SummaryButton data={enquiries.data} /> : null}
            </div>
          }
        />
        <Tabs view={view} own={known?.own ?? false} onChoose={(next) => choose({ view: next })} />
        <div role="tabpanel" id="results-panel" aria-labelledby={`results-${view}`} className="r-sheet">
          <ListProvider names={known?.names ?? {}}>
            {view === "deals" ? (
              <QueryState query={deals} what={t("viewDeals")} lines={8}>
                {(data) => <DealsView data={data} />}
              </QueryState>
            ) : (
              <QueryState query={enquiries} what={t("title")} lines={8}>
                {(data) =>
                  view === "enquiries" ? (
                    <EnquiriesView data={data} whole={agent === "all"} />
                  ) : (
                    <QueryState query={deals} what={t("viewDeals")} lines={8}>
                      {(more) => <TeamView data={data} deals={more} agent={agent} />}
                    </QueryState>
                  )
                }
              </QueryState>
            )}
          </ListProvider>
        </div>
      </div>
    </div>
  );
}

function Subtitle({ period, known }: { period: Period; known: Common | undefined }) {
  const t = useT("results");
  const { day } = useWords();
  const name =
    known?.startedOn && known.startedOn >= known.span.from ? t("since", { day: day(known.startedOn) }) : t(`period_${period}`);
  return known?.own ? t("ownWork", { period: name }) : name;
}

function Tabs({ view, own, onChoose }: { view: View; own: boolean; onChoose: (view: View) => void }) {
  const t = useT("results");
  const labels: Record<View, string> = {
    enquiries: t("viewEnquiries"),
    deals: t("viewDeals"),
    team: t(own ? "viewMine" : "viewTeam"),
  };
  const move = (event: KeyboardEvent<HTMLDivElement>) => {
    const step = { ArrowRight: 1, ArrowLeft: -1 }[event.key];
    if (!step) return;
    event.preventDefault();
    const next = VIEWS[(VIEWS.indexOf(view) + step + VIEWS.length) % VIEWS.length];
    onChoose(next);
    document.getElementById(`results-${next}`)?.focus();
  };
  return (
    <div className="section-tabs" role="tablist" aria-label={t("title")} onKeyDown={move}>
      {VIEWS.map((entry) => (
        <button
          key={entry}
          type="button"
          className="section-tab"
          role="tab"
          id={`results-${entry}`}
          aria-controls="results-panel"
          aria-selected={view === entry}
          tabIndex={view === entry ? 0 : -1}
          onClick={() => onChoose(entry)}
        >
          {labels[entry]}
        </button>
      ))}
    </div>
  );
}
