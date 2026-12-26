"use client";

import Link from "next/link";
import { useSearchParams } from "next/navigation";
import { useQuery } from "@tanstack/react-query";
import { useState } from "react";
import { LinkPicker, type Linked } from "@/components/crm/records/link-picker";
import { useFormat } from "@/components/invizo/layout/workspace-context";
import { Card } from "@/components/invizo/ui/card";
import { EmptyState } from "@/components/invizo/ui/empty-state";
import { Field, TextField } from "@/components/invizo/ui/field";
import { Modal } from "@/components/invizo/ui/modal";
import { PageHeader } from "@/components/invizo/ui/page-header";
import { QueryState } from "@/components/invizo/ui/query-state";
import { StatusPill, type StatusTone } from "@/components/invizo/ui/status-pill";
import { TableBox } from "@/components/invizo/ui/table-box";
import { LinkTabs } from "@/components/invizo/ui/tabs";
import { request } from "@/lib/http/client";
import { useSave } from "@/lib/http/use-save";
import { useT } from "@/lib/i18n/client";
import type { EnquiryList, EnquiryRow } from "@/lib/intake/review";

const KEY = ["enquiries"];
const TONES: Record<EnquiryRow["status"], StatusTone> = {
  ...{ NEW: "info", REVIEW: "warning", LEAD: "success", DOUBLE: "neutral", DISMISSED: "neutral" },
};

/** Above the leads, only while something waits. */
export function WaitingEnquiries() {
  const t = useT("intake");
  const { data } = useQuery({
    queryKey: [...KEY, "count"],
    queryFn: () => request<{ waiting: number }>("/api/enquiries?show=count"),
  });
  if (!data?.waiting) return null;
  return (
    <div className="ui-notice" data-tone="warning" role="status">
      {t("waitingNotice", { count: data.waiting })}{" "}
      <Link className="link" href="/leads/enquiries">
        {t("waitingLink")}
      </Link>
    </div>
  );
}

export function Enquiries() {
  const t = useT("intake");
  const format = useFormat();
  const show = useSearchParams().get("show") === "done" ? "done" : "waiting";
  const [open, setOpen] = useState<EnquiryRow | null>(null);
  const query = useQuery({
    queryKey: [...KEY, show],
    queryFn: () => request<EnquiryList>(`/api/enquiries?show=${show}`),
  });
  return (
    <div className="crm-page">
      <PageHeader title={t("reviewTitle")} subtitle={t("reviewBody")} />
      <LinkTabs
        label={t("reviewTitle")}
        current={`/leads/enquiries${show === "done" ? "?show=done" : ""}`}
        tabs={[
          { href: "/leads/enquiries", label: t("showWaiting") },
          { href: "/leads/enquiries?show=done", label: t("showDone") },
        ]}
      />
      <Card>
        <QueryState query={query} what={t("reviewTitle")}>
          {({ rows }) =>
            rows.length ? (
              <TableBox>
                <table className="shell-table crm-table">
                  <thead>
                    <tr>
                      <th>{t("subject")}</th>
                      <th>{t("from")}</th>
                      <th>{t("received")}</th>
                      <th>{t(show === "done" ? "state" : "why")}</th>
                      <th />
                    </tr>
                  </thead>
                  <tbody>
                    {rows.map((row) => (
                      <tr key={row.id}>
                        <td data-main>{row.subject || row.values.name || t("noSubject")}</td>
                        <td data-label={t("from")}>{row.sender}</td>
                        <td data-label={t("received")}>{format.dateTime(row.receivedAt)}</td>
                        <td data-label={t(show === "done" ? "state" : "why")}>
                          {row.reason && row.status === "REVIEW" ? (
                            t(`reason_${row.reason}`)
                          ) : (
                            <StatusPill tone={TONES[row.status]}>{t(`status_${row.status}`)}</StatusPill>
                          )}
                        </td>
                        <td data-actions>
                          <button type="button" className="shell-btn" data-size="sm" onClick={() => setOpen(row)}>
                            {t("look")}
                          </button>
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </TableBox>
            ) : (
              <EmptyState
                title={t(show === "done" ? "doneEmpty" : "reviewEmpty")}
                body={t(show === "done" ? "doneEmptyBody" : "reviewEmptyBody")}
              />
            )
          }
        </QueryState>
      </Card>
      {open ? <OneEnquiry row={open} onClose={() => setOpen(null)} /> : null}
    </div>
  );
}

/** The original on one side, what to make of it on the other. */
function OneEnquiry({ row, onClose }: { row: EnquiryRow; onClose: () => void }) {
  const t = useT("intake");
  const waits = row.status === "REVIEW";
  const [values, setValues] = useState({
    name: row.values.name ?? "",
    email: row.values.email ?? "",
    phone: row.values.phone ?? "",
    message: row.values.message ?? "",
  });
  const [home, setHome] = useState<Linked[]>([]);
  const set = (key: keyof typeof values) => (value: string) => setValues({ ...values, [key]: value });
  const decide = useSave((body: object) => request(`/api/enquiries/${row.id}`, { body }), {
    ...{ refresh: [KEY, ["records", "leads"]], onDone: onClose },
    done: (_, body) => t((body as { do: string }).do === "lead" ? "made" : "dismissed"),
  });
  const { fields } = decide;
  return (
    <Modal title={row.subject || t("noSubject")} onClose={onClose} maxWidth={waits ? 960 : 640}>
      <div className={waits ? "intake-sides" : undefined}>
        <section aria-label={t("original")}>
          <h3 className="ui-label">{t("original")}</h3>
          <pre className="intake-original" tabIndex={0}>
            {row.text}
          </pre>
          {row.files.length ? <p className="ui-hint">{t("files", { names: row.files.join(", ") })}</p> : null}
        </section>
        {waits ? (
          <form
            className="ui-form"
            onSubmit={(event) => {
              event.preventDefault();
              void decide.run({ do: "lead", ...values, propertyId: home[0]?.id ?? null });
            }}
          >
            {row.reason ? <p>{t(`reason_${row.reason}`)}</p> : null}
            {decide.error && !Object.keys(fields).length ? (
              <p className="ui-error" role="alert">
                {decide.error.message}
              </p>
            ) : null}
            <TextField label={t("name")} value={values.name} onChange={set("name")} error={fields.name} />
            <TextField label={t("email")} type="email" value={values.email} onChange={set("email")} error={fields.email} />
            <TextField label={t("phone")} type="tel" value={values.phone} onChange={set("phone")} error={fields.phone} />
            <Field label={t("message")} optional error={fields.message}>
              {(ids) => (
                <textarea
                  {...ids}
                  className="ui-input"
                  rows={4}
                  value={values.message}
                  onChange={(event) => set("message")(event.target.value)}
                />
              )}
            </Field>
            <LinkPicker label={t("property")} slug="properties" value={home} onChange={setHome} single optional />
            <div className="ui-actions" data-align="end">
              <button
                type="button"
                className="shell-btn"
                disabled={decide.busy}
                onClick={() => void decide.run({ do: "dismiss" })}
              >
                {t("dismiss")}
              </button>
              <button type="submit" className="shell-btn" data-variant="primary" disabled={decide.busy}>
                {t("makeLead")}
              </button>
            </div>
          </form>
        ) : row.leadId ? (
          <Link className="link" href={`/leads/${row.leadId}`}>
            {t("openLead")}
          </Link>
        ) : null}
      </div>
    </Modal>
  );
}
