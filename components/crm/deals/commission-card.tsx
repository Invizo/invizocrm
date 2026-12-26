"use client";

import { useQuery } from "@tanstack/react-query";
import { TableBox } from "@/components/invizo/ui/table-box";
import { useState } from "react";
import { X } from "lucide-react";
import { useDay } from "@/components/crm/deals/shared";
import { useColleagues } from "@/components/crm/records/shared";
import { useFormat, useWorkspace } from "@/components/invizo/layout/workspace-context";
import { Card } from "@/components/invizo/ui/card";
import { CardHeader } from "@/components/invizo/ui/card-header";
import { SelectField, TextField } from "@/components/invizo/ui/field";
import { LoadError } from "@/components/invizo/ui/load-error";
import { Modal } from "@/components/invizo/ui/modal";
import { DialogActions } from "@/components/settings/dialog-actions";
import type { CommissionView, ShareView } from "@/lib/deals/commission";
import { SHARE_KINDS } from "@/lib/deals/words";
import { request } from "@/lib/http/client";
import { useSave } from "@/lib/http/use-save";
import { useT } from "@/lib/i18n/client";

const keyOf = (dealId: string) => ["deal", dealId, "commission"];

/** Who earns what on this deal, and what was paid. An agent without the right to see all of it gets their own line. */
export function CommissionCard({ dealId }: { dealId: string }) {
  const t = useT("deals");
  const c = useT("common");
  const format = useFormat();
  const dayOf = useDay();
  const colleagues = useColleagues();
  const { userId } = useWorkspace();
  const [editing, setEditing] = useState(false);
  const query = useQuery({
    queryKey: keyOf(dealId),
    queryFn: () => request<{ commission: CommissionView | null }>(`/api/deals/${dealId}/commission`),
  });
  const data = query.data?.commission;
  if (query.isError && !query.data)
    return (
      <Card>
        <CardHeader>{t("commission")}</CardHeader>
        <LoadError message={c("loadFailed", { what: t("commission") })} onRetry={() => void query.refetch()} />
      </Card>
    );
  if (!data) return null;
  const money = (amount: string) => format.money(amount, data.currency);
  const nameOf = (share: ShareView) =>
    share.kind === "agency"
      ? t("shareKind_agency")
      : share.kind === "partner"
        ? share.name
        : share.userId === userId && !data.all
          ? t("commissionOwn")
          : colleagues.data?.people.find((person) => person.id === share.userId)?.name;
  return (
    <Card>
      <CardHeader
        actions={
          data.mayEdit ? (
            <button type="button" className="shell-btn" data-size="sm" onClick={() => setEditing(true)}>
              {data.shares.length ? c("edit") : t("commissionSet")}
            </button>
          ) : null
        }
      >
        {t("commission")}
      </CardHeader>
      {data.shares.length ? (
        <>
          {data.all ? (
            <p className="crm-pad">
              {data.amount
                ? t("commissionFixed", { amount: money(data.amount) })
                : data.total
                  ? t("commissionRateTotal", { rate: data.rate!, total: money(data.total) })
                  : `${t("commissionRate", { rate: data.rate! })}. ${t("commissionNoPrice")}`}
            </p>
          ) : null}
          <TableBox>
            <table className="shell-table crm-table">
              <thead>
                <tr>
                  <th>{t("shareWho")}</th>
                  <th className="num">{t("sharePercent")}</th>
                  <th className="num">{t("shareExpected")}</th>
                  <th className="num">{t("sharePaid")}</th>
                </tr>
              </thead>
              <tbody>
                {data.shares.map((share) => (
                  <tr key={share.id}>
                    <td data-main="">{nameOf(share)}</td>
                    <td className="num" data-label={t("sharePercent")}>
                      {format.percent(Number(share.percent))}
                    </td>
                    <td className="num" data-label={t("shareExpected")}>
                      {share.expected ? money(share.expected) : null}
                    </td>
                    <td className="num" data-label={t("sharePaid")}>
                      {Number(share.paidAmount) ? (
                        share.paidOn ? (
                          t("sharePaidLine", { amount: money(share.paidAmount), day: dayOf(share.paidOn) })
                        ) : (
                          money(share.paidAmount)
                        )
                      ) : (
                        <span className="muted">{t("shareNotPaid")}</span>
                      )}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </TableBox>
        </>
      ) : (
        <p className="muted crm-pad">{t("commissionNone")}</p>
      )}
      {editing ? <CommissionForm dealId={dealId} now={data} onClose={() => setEditing(false)} /> : null}
    </Card>
  );
}

type Line = {
  /** Only to tell the rows of the form apart. */
  key: number;
  kind: (typeof SHARE_KINDS)[number];
  userId: string;
  name: string;
  percent: string;
  paidAmount: string;
  paidOn: string;
};
const lineOf = (share: ShareView, key: number): Line => ({
  key,
  kind: share.kind as Line["kind"],
  userId: share.userId ?? "",
  name: share.name ?? "",
  percent: share.percent,
  paidAmount: Number(share.paidAmount) ? share.paidAmount : "",
  paidOn: share.paidOn?.slice(0, 10) ?? "",
});
const empty = (key: number, kind: Line["kind"], percent: string): Line => ({
  ...{ key, kind, percent },
  ...{ userId: "", name: "", paidAmount: "", paidOn: "" },
});

function CommissionForm({ dealId, now, onClose }: { dealId: string; now: CommissionView; onClose: () => void }) {
  const t = useT("deals");
  const r = useT("records");
  const colleagues = useColleagues();
  const [kind, setKind] = useState(now.amount ? "amount" : "rate");
  const [counted, setCounted] = useState(now.amount ?? now.rate ?? "");
  const [lines, setLines] = useState<Line[]>(now.shares.length ? now.shares.map(lineOf) : [empty(0, "agency", "100")]);
  const save = useSave(
    () =>
      request(`/api/deals/${dealId}/commission`, {
        method: "PUT",
        body: {
          [kind]: counted,
          shares: lines.map((line) => ({
            ...{ kind: line.kind, percent: line.percent, paidAmount: line.paidAmount || "0", paidOn: line.paidOn || null },
            userId: line.userId || null,
            name: line.name || null,
          })),
        },
      }),
    { quiet: true, done: t("commissionSaved"), refresh: [keyOf(dealId), ["timeline"]], onDone: onClose },
  );
  const set = (key: number, change: Partial<Line>) =>
    setLines((before) => before.map((line) => (line.key === key ? { ...line, ...change } : line)));
  // Counted in thousandths, because 33.3 and 66.7 are not exact as they are.
  const sum = lines.reduce((total, line) => total + Math.round((Number(line.percent) || 0) * 1000), 0) / 1000;
  const off = Math.round(Math.abs(100 - sum) * 1000) / 1000;
  return (
    <Modal title={t("commission")} onClose={onClose} maxWidth={720}>
      <form
        className="ui-form"
        noValidate
        onSubmit={(event) => {
          event.preventDefault();
          void save.run();
        }}
      >
        <div className="ui-form-row">
          <SelectField
            label={t("commissionKind")}
            value={kind}
            onChange={(next) => {
              setKind(next);
              setCounted("");
            }}
            options={(["rate", "amount"] as const).map((value) => ({ value, label: t(`commissionKind_${value}`) }))}
          />
          <TextField
            label={kind === "rate" ? t("commissionPercent") : r("withUnit", { label: t("commissionAmount"), unit: now.currency })}
            inputMode="decimal"
            autoComplete="off"
            value={counted}
            onChange={setCounted}
            error={save.fields.rate ?? save.fields.amount}
          />
        </div>
        <fieldset className="crm-plain">
          <legend className="crm-heading">{t("shares")}</legend>
          {lines.map((line, index) => {
            const error = (field: string) => save.fields[`shares.${index}.${field}`];
            return (
              <div key={line.key} className="share-line">
                <SelectField
                  label={t("shareWho")}
                  value={line.kind}
                  onChange={(value) => set(line.key, { kind: value as Line["kind"] })}
                  options={SHARE_KINDS.map((value) => ({ value, label: t(`shareKind_${value}`) }))}
                />
                {line.kind === "agent" ? (
                  <SelectField
                    label={t("sharePerson")}
                    value={line.userId}
                    onChange={(userId) => set(line.key, { userId })}
                    options={[
                      { value: "", label: r("choose") },
                      ...(colleagues.data?.people ?? []).map((person) => ({ value: person.id, label: person.name })),
                    ]}
                    error={error("userId")}
                  />
                ) : line.kind === "partner" ? (
                  <TextField
                    label={t("sharePartner")}
                    value={line.name}
                    onChange={(name) => set(line.key, { name })}
                    error={error("name")}
                  />
                ) : null}
                <TextField
                  label={t("sharePercent")}
                  inputMode="decimal"
                  autoComplete="off"
                  value={line.percent}
                  onChange={(percent) => set(line.key, { percent })}
                  error={error("percent")}
                />
                <TextField
                  label={r("withUnit", { label: t("sharePaid"), unit: now.currency })}
                  optional
                  inputMode="decimal"
                  autoComplete="off"
                  value={line.paidAmount}
                  onChange={(paidAmount) => set(line.key, { paidAmount })}
                  error={error("paidAmount")}
                />
                <TextField
                  label={t("sharePaidOn")}
                  optional
                  type="date"
                  value={line.paidOn}
                  onChange={(paidOn) => set(line.key, { paidOn })}
                  error={error("paidOn")}
                />
                <button
                  type="button"
                  className="shell-icon-btn"
                  data-variant="ghost"
                  aria-label={t("shareRemove", { number: index + 1 })}
                  disabled={lines.length === 1}
                  onClick={() => setLines((before) => before.filter((other) => other.key !== line.key))}
                >
                  <X size={16} strokeWidth={1.75} aria-hidden />
                </button>
              </div>
            );
          })}
        </fieldset>
        <div className="ui-actions share-sum">
          <button
            type="button"
            className="shell-btn"
            data-size="sm"
            onClick={() =>
              setLines((before) => [
                ...before,
                empty(Math.max(...before.map((line) => line.key)) + 1, "agent", sum < 100 ? String(off) : ""),
              ])
            }
          >
            {t("shareAdd")}
          </button>
          <span role="status" className={off ? "ui-error" : "muted"}>
            {t(off === 0 ? "shareSum" : sum < 100 ? "shareSumShort" : "shareSumLong", { sum: String(sum), off: String(off) })}
          </span>
        </div>
        {save.fields.shares || (save.error && !Object.keys(save.fields).length) ? (
          <p className="ui-error" role="alert">
            {save.fields.shares ?? save.error?.message}
          </p>
        ) : null}
        <DialogActions onClose={onClose} disabled={save.busy} />
      </form>
    </Modal>
  );
}
