"use client";

import Link from "next/link";
import { useQuery } from "@tanstack/react-query";
import { useFormat, useWorkspace } from "@/components/invizo/layout/workspace-context";
import { Card } from "@/components/invizo/ui/card";
import { CardHeader } from "@/components/invizo/ui/card-header";
import { askFirst } from "@/components/invizo/ui/confirm";
import { PageHeader } from "@/components/invizo/ui/page-header";
import { QueryState } from "@/components/invizo/ui/query-state";
import { StatusPill, type StatusTone } from "@/components/invizo/ui/status-pill";
import { request } from "@/lib/http/client";
import { useSave } from "@/lib/http/use-save";
import { useT } from "@/lib/i18n/client";
import type { ServiceState, ServiceView } from "@/lib/integrations/services";

const SERVICES_KEY = ["integrations"];
const TONE: Record<ServiceState, StatusTone> = {
  attention: "warning",
  connected: "success",
  off: "neutral",
  notSetUp: "neutral",
};

/** Every outside service in one list. What needs attention stands first and says what to do. */
export function Integrations() {
  const t = useT("developers");
  const { name: workspace } = useWorkspace();
  const query = useQuery({
    queryKey: SERVICES_KEY,
    queryFn: () => request<{ services: ServiceView[] }>("/api/developers/integrations"),
  });
  return (
    <>
      <PageHeader title={t("intTitle")} subtitle={t("intBody", { workspace })} />
      <Card>
        <CardHeader>{t("intList")}</CardHeader>
        <QueryState query={query} what={t("intList")} lines={6}>
          {({ services }) => (
            <ul className="ui-rows dev-services">
              {services.map((service) => (
                <ServiceRow key={service.id} service={service} />
              ))}
            </ul>
          )}
        </QueryState>
      </Card>
    </>
  );
}

function ServiceRow({ service }: { service: ServiceView }) {
  const t = useT("developers");
  const format = useFormat();
  const name = t(`svc_${service.id}_name`);
  const disconnect = useSave(() => request(`/api/developers/integrations/${service.id}`, { method: "DELETE" }), {
    done: t("intDisconnected", { name }),
    refresh: [SERVICES_KEY],
  });
  const live = service.state === "connected" || service.state === "attention";
  const facts = [
    service.operator ? t("intOperator") : null,
    live && service.connectedAt
      ? service.connectedBy
        ? t("intBy", { name: service.connectedBy, date: format.date(service.connectedAt) })
        : t("intAt", { date: format.date(service.connectedAt) })
      : null,
    live && service.count !== null && service.count > 0 ? t("intCount", { count: service.count }) : null,
    live && !service.operator
      ? service.lastWorkedAt
        ? t("intWorked", { ago: format.ago(service.lastWorkedAt) })
        : t("intNotWorkedYet")
      : null,
  ].filter(Boolean);
  return (
    <li data-state={service.state}>
      <div className="dev-service">
        <h3>
          {name} <StatusPill tone={TONE[service.state]}>{t(`state_${service.state}`)}</StatusPill>
        </h3>
        {service.state === "attention" ? (
          <p className="ui-notice" data-tone="warning">
            {t(`svc_${service.id}_fix`)}
          </p>
        ) : null}
        {service.state === "notSetUp" ? <p>{t("intNotSetUp")}</p> : null}
        <dl>
          <div>
            <dt>{t("intFor")}</dt>
            <dd>{t(`svc_${service.id}_for`)}</dd>
          </div>
          <div>
            <dt>{t("intData")}</dt>
            <dd>{t(`svc_${service.id}_data`)}</dd>
          </div>
        </dl>
        {facts.length ? <p className="muted">{facts.join(". ")}.</p> : null}
      </div>
      <span className="ui-actions">
        {service.setup ? (
          <Link href={service.setup} className="shell-btn" data-size="sm">
            {t("intSetup")}
            <span className="sr-only">: {name}</span>
          </Link>
        ) : null}
        {service.operator || service.state === "notSetUp" ? (
          <Link href={`/developers/integrations/guide#${service.id}`} className="shell-btn" data-size="sm">
            {t("intGuide")}
            <span className="sr-only">: {name}</span>
          </Link>
        ) : null}
        {service.canDisconnect ? (
          <button
            type="button"
            className="shell-btn"
            data-size="sm"
            disabled={disconnect.busy}
            onClick={() =>
              void askFirst(t("intDisconnectQuestion", { name }), t("intDisconnect")).then((yes) => {
                if (yes) void disconnect.run();
              })
            }
          >
            {t("intDisconnect")}
            <span className="sr-only">: {name}</span>
          </button>
        ) : null}
      </span>
    </li>
  );
}
