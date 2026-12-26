"use client";

import Link from "next/link";
import { useSearchParams } from "next/navigation";
import { useQuery } from "@tanstack/react-query";
import { RuleEditor } from "@/components/crm/automation/rule-editor";
import { RuleList } from "@/components/crm/automation/rule-list";
import { RunDialog, RunList } from "@/components/crm/automation/run-list";
import { AUTOMATION } from "@/components/crm/automation/words";
import { EmptyState } from "@/components/invizo/ui/empty-state";
import { PageHeader } from "@/components/invizo/ui/page-header";
import { QueryState } from "@/components/invizo/ui/query-state";
import { LinkTabs } from "@/components/invizo/ui/tabs";
import type { AutomationView } from "@/lib/automation/store";
import { request } from "@/lib/http/client";
import { useT } from "@/lib/i18n/client";

const PAGE = "/settings/automation";

/** Rules and what they did. The open rule and run stand in the address, so both can be linked to. */
export function Automation() {
  const t = useT("automation");
  const find = useSearchParams();
  const ruleId = find.get("rule");
  const runId = find.get("run");
  const tab = find.get("tab") === "runs" ? "runs" : "rules";
  const query = useQuery({ queryKey: AUTOMATION, queryFn: () => request<AutomationView>("/api/automation") });
  if (ruleId && tab === "rules" && !runId)
    return (
      <QueryState query={query} what={t("title")}>
        {(view) => {
          const rule = view.rules.find((entry) => entry.id === ruleId) ?? null;
          return rule || ruleId === "new" ? (
            <RuleEditor key={`${ruleId}:${rule?.version}`} rule={rule} view={view} />
          ) : (
            <EmptyState title={t("allRules")} body={t("empty")} action={<Link href={PAGE}>{t("allRules")}</Link>} />
          );
        }}
      </QueryState>
    );
  return (
    <>
      <PageHeader
        title={t("title")}
        subtitle={t("body")}
        actions={
          <Link className="shell-btn" data-variant="primary" href={`${PAGE}?rule=new`}>
            {t("create")}
          </Link>
        }
      />
      <LinkTabs
        label={t("tabs")}
        current={tab === "runs" || runId ? `${PAGE}?tab=runs` : PAGE}
        tabs={[
          { href: PAGE, label: t("rules") },
          { href: `${PAGE}?tab=runs`, label: t("runs") },
        ]}
      />
      <QueryState query={query} what={t("title")}>
        {(view) => (tab === "runs" || runId ? <RunList view={view} ruleId={ruleId} /> : <RuleList view={view} />)}
      </QueryState>
      {runId && query.data ? <RunDialog id={runId} names={query.data.names} /> : null}
    </>
  );
}
