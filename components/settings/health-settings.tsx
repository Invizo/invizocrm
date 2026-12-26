"use client";

import { useQuery } from "@tanstack/react-query";
import Link from "next/link";
import { useFormat } from "@/components/invizo/layout/workspace-context";
import { Card } from "@/components/invizo/ui/card";
import { CardHeader } from "@/components/invizo/ui/card-header";
import { askFirst } from "@/components/invizo/ui/confirm";
import { PageHeader } from "@/components/invizo/ui/page-header";
import { QueryState } from "@/components/invizo/ui/query-state";
import { StatusPill } from "@/components/invizo/ui/status-pill";
import { request } from "@/lib/http/client";
import { useSave } from "@/lib/http/use-save";
import { useT } from "@/lib/i18n/client";
import type { HealthView, Part } from "@/lib/operations/health";

const KEY = ["installation"];
const TONE = { attention: "danger", connected: "success", off: "neutral", notSetUp: "neutral" } as const;

/** What works, what does not and what that means, for the person who has to do something about it. */
export function HealthSettings() {
  const t = useT("operations");
  const query = useQuery({ queryKey: KEY, queryFn: () => request<HealthView>("/api/installation"), refetchInterval: 30_000 });
  return (
    <>
      <PageHeader title={t("healthTitle")} subtitle={t("healthBody")} />
      <QueryState query={query} what={t("healthTitle")}>
        {(view) => <Health view={view} />}
      </QueryState>
    </>
  );
}

function Health({ view }: { view: HealthView }) {
  const t = useT("operations");
  const d = useT("developers");
  const format = useFormat();
  return (
    <>
      <SendingPaused since={view.sendingPausedAt} mayResume={view.mayResume} />
      <Card>
        <CardHeader>{t("partsTitle")}</CardHeader>
        <ul className="ui-rows">
          {view.parts.map((part) => (
            <PartRow key={part.name} part={part} waiting={view.waiting} />
          ))}
        </ul>
      </Card>
      <Card>
        <CardHeader>{t("servicesTitle")}</CardHeader>
        <ul className="ui-rows">
          {view.services
            .filter((service) => service.state === "attention" || service.state === "connected")
            .map((service) => (
              <li key={service.id} className="health-row">
                <div>
                  <strong>{d(`svc_${service.id}_name`)}</strong>
                  <p className="ui-hint">
                    {service.lastWorkedAt ? t("lastWorked", { when: format.dateTime(service.lastWorkedAt) }) : t("neverUsed")}
                  </p>
                  {service.state === "attention" ? (
                    <p className="ui-error">
                      {service.lastError ?? d(`svc_${service.id}_fix`)}
                      {service.refusedAt ? ` ${t("failedAt", { when: format.dateTime(service.refusedAt) })}` : ""}
                    </p>
                  ) : null}
                  {service.state === "attention" && service.setup ? (
                    <Link className="link" href={service.setup}>
                      {t("openSetup")}
                    </Link>
                  ) : null}
                </div>
                <ServiceState state={service.state} used={Boolean(service.lastWorkedAt)} />
              </li>
            ))}
        </ul>
      </Card>
      {view.failedJobs ? (
        <p>
          <Link className="link" href="/settings/jobs">
            {t("failedJobs", { count: view.failedJobs })}
          </Link>
        </p>
      ) : null}
    </>
  );
}

/** Nothing is called working before it was seen to work. */
function ServiceState({ state, used }: { state: keyof typeof TONE; used: boolean }) {
  const t = useT("operations");
  if (state === "attention") return <StatusPill tone={TONE[state]}>{t("notWorking")}</StatusPill>;
  return used ? <StatusPill tone={TONE[state]}>{t("working")}</StatusPill> : <StatusPill tone="neutral">{t("ready")}</StatusPill>;
}

function PartRow({ part, waiting }: { part: Part; waiting: number | null }) {
  const t = useT("operations");
  const format = useFormat();
  return (
    <li className="health-row">
      <div>
        <strong>{t(`part_${part.name}`)}</strong>
        {part.ok ? (
          <p className="ui-hint">
            {part.name === "queue" && waiting ? t("jobsWaiting", { count: waiting }) : t(`part_${part.name}_for`)}
          </p>
        ) : (
          <>
            <p className="ui-error">
              {part.lastOkAt ? t("stoppedSince", { when: format.dateTime(part.lastOkAt) }) : t("neverWorked")}{" "}
              {t(`part_${part.name}_stops`)}
            </p>
            <p className="ui-hint">
              {t(`part_${part.name}_fix`)}
              {part.lastError ? ` ${t("reason", { reason: part.lastError })}` : ""}
            </p>
          </>
        )}
      </div>
      <StatusPill tone={part.ok ? "success" : "danger"}>{t(part.ok ? "working" : "notWorking")}</StatusPill>
    </li>
  );
}

/** Also shown above the outbox, where people look when nothing arrives. */
export function SendingPaused({ since, mayResume }: { since: string | null; mayResume: boolean }) {
  const t = useT("operations");
  const format = useFormat();
  const resume = useSave(() => request("/api/installation/sending", { method: "POST" }), {
    done: t("sendingOn"),
    refresh: [KEY, ["outbox"]],
  });
  if (!since) return null;
  return (
    <div className="ui-notice" data-tone="warning">
      <p>
        <strong>{t("pausedTitle")}</strong> {t("pausedBody", { when: format.dateTime(since) })}
      </p>
      {mayResume ? (
        <button
          type="button"
          className="shell-btn"
          data-size="sm"
          disabled={resume.busy}
          onClick={async () => {
            if (await askFirst(t("resumeQuestion"), t("resume"), "plain")) void resume.run();
          }}
        >
          {t("resume")}
        </button>
      ) : (
        <p className="ui-hint">{t("resumeAdmin")}</p>
      )}
    </div>
  );
}
