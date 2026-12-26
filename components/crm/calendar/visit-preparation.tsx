"use client";

import Link from "next/link";
import { useQuery } from "@tanstack/react-query";
import { useFormat } from "@/components/invizo/layout/workspace-context";
import { LoadError } from "@/components/invizo/ui/load-error";
import type { Earlier, Preparation } from "@/lib/calendar/preparation";
import { request } from "@/lib/http/client";
import { useT } from "@/lib/i18n/client";

const HREF = {
  property: (id: string) => `/properties/${id}`,
  deal: (id: string) => `/deals/${id}`,
  visit: (id: string) => `/calendar?event=${id}`,
  owner: (id: string) => `/contacts/${id}`,
} satisfies Record<Earlier["kind"], (id: string) => string>;

/**
 * What to read before a valuation visit: what the owner said, the lead and the conversation, and what the agency did at
 * the same address before. The server leaves out every record this person may not read.
 */
export function VisitPreparation({ id }: { id: string }) {
  const t = useT("calendar");
  const c = useT("common");
  const r = useT("records");
  const format = useFormat();
  const query = useQuery({
    queryKey: ["event", id, "preparation"],
    queryFn: () => request<Preparation>(`/api/events/${id}/preparation`),
    retry: false,
  });
  const found = query.data;

  const detail = (entry: Earlier): string => {
    if (entry.kind === "owner") return t("prepOwner");
    if (entry.kind === "visit") {
      const type = t(`type_${entry.type as "VALUATION"}`);
      const when = format.date(entry.startsAt);
      return entry.status === "CANCELLED" ? t("prepVisitCancelled", { type, when }) : `${type}, ${when}`;
    }
    const day = entry.closedOn ? format.date(`${entry.closedOn}T12:00:00Z`) : null;
    if (entry.kind === "property") return [r(`status_${entry.status as "SOLD"}`), day].filter(Boolean).join(", ");
    return [entry.stage, entry.finalPrice ? format.money(entry.finalPrice, entry.currency) : null, day]
      .filter(Boolean)
      .join(", ");
  };

  return (
    <section className="cal-prep" aria-labelledby={`prep-${id}`}>
      <h3 className="crm-heading" id={`prep-${id}`}>
        {t("prepTitle")}
      </h3>
      {!found ? (
        query.isError ? (
          <LoadError message={c("loadFailed", { what: t("prepTitle") })} onRetry={() => void query.refetch()} />
        ) : (
          <p role="status">{c("loading")}</p>
        )
      ) : (
        <>
          <dl className="crm-facts" style={{ padding: 0 }}>
            {found.said.type ? (
              <>
                <dt>{t("prepKind")}</dt>
                <dd>{r(`type_${found.said.type as "house"}`)}</dd>
              </>
            ) : null}
            {found.said.reason ? (
              <>
                <dt>{t("prepReason")}</dt>
                <dd>{t(`prepReason_${found.said.reason}`)}</dd>
              </>
            ) : null}
            {found.said.timeline ? (
              <>
                <dt>{t("prepTimeline")}</dt>
                <dd>{found.said.timeline}</dd>
              </>
            ) : null}
            {found.said.about ? (
              <>
                <dt>{t("prepAbout")}</dt>
                <dd>{found.said.about}</dd>
              </>
            ) : null}
            {found.lead ? (
              <>
                <dt>{t("prepLead")}</dt>
                <dd>
                  <Link className="link" href={`/leads/${found.lead.id}`}>
                    {found.lead.name}
                  </Link>
                </dd>
              </>
            ) : null}
            {found.conversation ? (
              <>
                <dt>{t("prepConversation")}</dt>
                <dd>
                  <Link className="link" href={`/support/inbox?ticket=${found.conversation.ticketId}`}>
                    {found.conversation.subject}
                  </Link>
                </dd>
              </>
            ) : null}
          </dl>
          <h4 className="cal-prep-sub">{t("prepEarlier")}</h4>
          {found.earlier.length ? (
            <ul className="cal-prep-list">
              {found.earlier.map((entry) => (
                <li key={`${entry.kind}-${entry.id}`}>
                  <Link className="link" href={HREF[entry.kind](entry.id)}>
                    {entry.name}
                  </Link>
                  <span className="muted">{detail(entry)}</span>
                </li>
              ))}
            </ul>
          ) : (
            <p className="muted">{t(found.address ? "prepNothing" : "prepNoAddress")}</p>
          )}
        </>
      )}
    </section>
  );
}
