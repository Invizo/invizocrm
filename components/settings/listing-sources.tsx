"use client";

import { useQuery } from "@tanstack/react-query";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useState } from "react";
import { useFormat } from "@/components/invizo/layout/workspace-context";
import { Card } from "@/components/invizo/ui/card";
import { EmptyState } from "@/components/invizo/ui/empty-state";
import { Field, SelectField, TextField } from "@/components/invizo/ui/field";
import { Modal } from "@/components/invizo/ui/modal";
import { PageHeader } from "@/components/invizo/ui/page-header";
import { QueryState } from "@/components/invizo/ui/query-state";
import { StatusPill, type StatusTone } from "@/components/invizo/ui/status-pill";
import { Check } from "@/components/settings/check";
import { DialogActions } from "@/components/settings/dialog-actions";
import { OutgoingFeeds } from "@/components/settings/outgoing-feeds";
import { PickList } from "@/components/settings/pick-list";
import { usePeople, useTeams } from "@/components/settings/queries";
import { request } from "@/lib/http/client";
import { useSave } from "@/lib/http/use-save";
import { useT } from "@/lib/i18n/client";
import { FORMATS, KINDS } from "@/lib/listings/shape";
import type { SourceRow, SourceView } from "@/lib/listings/sources";

export const FEEDS_KEY = ["listing-feeds"];
export const FEEDS = "/api/listings/sources";
export const feedPage = (id: string) => `/settings/listings?source=${id}`;
export const FEED_TONES: Record<SourceRow["status"], StatusTone> = {
  DRAFT: "info",
  ACTIVE: "success",
  PAUSED: "warning",
  ENDED: "neutral",
};
/** The code may be followed by a detail for the log, such as a file name. */
export const whyFailed = (t: ReturnType<typeof useT<"listings">>, error: string) =>
  t(`failed_${error.split(":")[0]}` as "failed_failed");
const EVERY = ["1", "4", "12", "24", "168"] as const;

export function ListingSources() {
  const t = useT("listings");
  const format = useFormat();
  const router = useRouter();
  const [adding, setAdding] = useState(false);
  const teams = useTeams();
  const query = useQuery({ queryKey: FEEDS_KEY, queryFn: () => request<{ sources: SourceRow[] }>(FEEDS) });
  const add = (
    <button type="button" className="shell-btn" data-variant="primary" onClick={() => setAdding(true)}>
      {t("add")}
    </button>
  );
  return (
    <>
      <PageHeader title={t("title")} subtitle={t("body")} actions={query.data?.sources.length ? add : null} />
      <QueryState query={query} what={t("title")}>
        {({ sources }) =>
          sources.length ? (
            <Card>
              <ul className="ui-rows">
                {sources.map((source) => (
                  <li key={source.id} className="feed-row">
                    <div>
                      <Link href={feedPage(source.id)}>
                        <strong>{source.name}</strong>
                      </Link>
                      <p className="muted">
                        {[
                          t(`format_${source.format}`),
                          t("homes", { count: source.homes }),
                          source.held ? t("held", { count: source.held }) : null,
                          source.lastGoodAt ? t("lastGood", { date: format.dateTime(source.lastGoodAt) }) : t("neverRead"),
                        ]
                          .filter(Boolean)
                          .join(", ")}
                      </p>
                      {source.error ? <p className="ui-error">{whyFailed(t, source.error)}</p> : null}
                    </div>
                    <StatusPill tone={FEED_TONES[source.status]}>{t(`status_${source.status}`)}</StatusPill>
                  </li>
                ))}
              </ul>
            </Card>
          ) : (
            <Card>
              <EmptyState title={t("none")} body={t("noneBody")} action={add} />
            </Card>
          )
        }
      </QueryState>
      <OutgoingFeeds teams={teams.data?.teams ?? []} />
      {adding ? <SourceForm onClose={() => setAdding(false)} onSaved={(id) => router.push(feedPage(id))} /> : null}
    </>
  );
}

export function SourceForm({
  source,
  onClose,
  onSaved,
}: {
  source?: SourceView;
  onClose: () => void;
  onSaved?: (id: string) => void;
}) {
  const t = useT("listings");
  const people = usePeople();
  const teams = useTeams();
  const [values, setValues] = useState({
    ...{ name: source?.name ?? "", kind: source?.kind ?? "url", format: source?.format ?? "custom" },
    ...{ address: source?.address ?? "", userName: source?.userName ?? "", secret: "" },
    ...{ everyHours: String(source?.everyHours ?? 24), assignedToId: source?.assignedToId ?? "", teamIds: source?.teamIds ?? [] },
    ...{
      publish: source?.publish ?? false,
      attribution: source?.rules.attribution ?? "",
      showOffice: source?.rules.showOffice ?? false,
    },
    ...{ mostPhotos: String(source?.rules.mostPhotos ?? ""), refreshHours: String(source?.rules.refreshHours ?? "") },
    onlyChanges: source?.rules.onlyChanges ?? false,
  });
  const set = (change: Partial<typeof values>) => setValues({ ...values, ...change });
  const { kind } = values;
  const save = useSave(
    () => {
      const { attribution, showOffice, mostPhotos, refreshHours, onlyChanges, ...rest } = values;
      const body = {
        ...rest,
        ...(kind === "upload" && { address: "", userName: "", secret: "" }),
        everyHours: Number(rest.everyHours),
        assignedToId: rest.assignedToId || null,
        rules: {
          attribution,
          showOffice,
          onlyChanges,
          mostPhotos: Number(mostPhotos) || null,
          refreshHours: Number(refreshHours) || null,
        },
      };
      return request<{ id: string }>(source ? `${FEEDS}/${source.id}` : FEEDS, { method: source ? "PUT" : "POST", body });
    },
    {
      done: t("saved"),
      refresh: [FEEDS_KEY],
      quiet: true,
      onDone: (saved) => {
        onClose();
        if (!source) onSaved?.(saved.id);
      },
    },
  );
  const { fields } = save;
  const every = EVERY.includes(values.everyHours as "1") ? EVERY : [...EVERY, values.everyHours as "1"];
  return (
    <Modal title={source ? t("formEdit", { name: source.name }) : t("formAdd")} onClose={onClose} maxWidth={640}>
      <form
        className="ui-form"
        onSubmit={(event) => {
          event.preventDefault();
          void save.run();
        }}
      >
        {save.error && !Object.keys(fields).length ? (
          <div className="ui-notice" data-tone="danger" role="alert">
            {save.error.message}
          </div>
        ) : null}
        <TextField
          label={t("name")}
          placeholder={t("namePlaceholder")}
          value={values.name}
          onChange={(name) => set({ name })}
          error={fields.name}
          maxLength={80}
        />
        <div className="ui-form-row">
          <SelectField
            label={t("kind")}
            value={kind}
            onChange={(next) =>
              set({
                kind: next as typeof kind,
                format: next === "reso" ? "reso" : values.format === "reso" ? "custom" : values.format,
              })
            }
            options={KINDS.map((value) => ({ value, label: t(`kind_${value}`) }))}
            error={fields.kind}
          />
          {kind === "reso" ? null : (
            <SelectField
              label={t("format")}
              value={values.format}
              onChange={(next) => set({ format: next as typeof values.format })}
              options={FORMATS.filter((value) => value !== "reso").map((value) => ({ value, label: t(`format_${value}`) }))}
              error={fields.format}
            />
          )}
        </div>
        {kind === "upload" ? null : (
          <>
            <TextField
              label={t("address")}
              hint={t(`addressHint_${kind}`)}
              value={values.address}
              onChange={(address) => set({ address })}
              error={fields.address}
              autoCapitalize="none"
              spellCheck={false}
            />
            <div className="ui-form-row">
              <TextField
                label={t("userName")}
                hint={kind === "sftp" ? undefined : t("userNameOptional")}
                optional={kind !== "sftp"}
                value={values.userName}
                onChange={(userName) => set({ userName })}
                error={fields.userName}
                autoComplete="off"
                autoCapitalize="none"
                spellCheck={false}
              />
              {kind === "sftp" ? (
                <Field
                  label={t("secret_sftp")}
                  hint={source?.secretHint ? t("secretKept", { hint: source.secretHint }) : undefined}
                  error={fields.secret}
                >
                  {(ids) => (
                    // A private key has many lines, so this is no password field.
                    <textarea
                      {...ids}
                      className="ui-input"
                      rows={3}
                      value={values.secret}
                      onChange={(event) => set({ secret: event.target.value })}
                      autoComplete="off"
                      spellCheck={false}
                    />
                  )}
                </Field>
              ) : (
                <TextField
                  label={t(kind === "reso" ? "secret_reso" : "secret")}
                  hint={source?.secretHint ? t("secretKept", { hint: source.secretHint }) : undefined}
                  optional
                  type="password"
                  value={values.secret}
                  onChange={(secret) => set({ secret })}
                  error={fields.secret}
                  autoComplete="new-password"
                />
              )}
            </div>
            <SelectField
              label={t("every")}
              value={values.everyHours}
              onChange={(everyHours) => set({ everyHours })}
              options={every.map((value) => ({ value, label: t(`every_${value}`) }))}
            />
          </>
        )}
        <SelectField
          label={t("assignedTo")}
          value={values.assignedToId}
          onChange={(assignedToId) => set({ assignedToId })}
          options={[
            { value: "", label: t("assignedNobody") },
            ...(people.data?.people ?? []).map((person) => ({ value: person.id, label: person.name })),
          ]}
        />
        <PickList
          legend={t("teams")}
          items={teams.data?.teams ?? []}
          chosen={values.teamIds}
          onChange={(teamIds) => set({ teamIds })}
          empty={t("noTeams")}
        />
        <Check label={t("publish")} hint={t("publishHint")} checked={values.publish} onChange={(publish) => set({ publish })} />
        <Check
          label={t("onlyChanges")}
          hint={t("onlyChangesHint")}
          checked={values.onlyChanges}
          onChange={(onlyChanges) => set({ onlyChanges })}
        />
        <fieldset className="ui-form">
          <legend className="ui-label">{t("rules")}</legend>
          <p className="ui-hint">{t("permission")}</p>
          <TextField
            label={t("attribution")}
            hint={t("attributionHint")}
            optional
            value={values.attribution}
            onChange={(attribution) => set({ attribution })}
            maxLength={300}
          />
          <Check label={t("showOffice")} checked={values.showOffice} onChange={(showOffice) => set({ showOffice })} />
          <TextField
            label={t("mostPhotos")}
            optional
            type="number"
            min={1}
            max={60}
            value={values.mostPhotos}
            onChange={(mostPhotos) => set({ mostPhotos })}
            error={fields["rules.mostPhotos"]}
          />
          <TextField
            label={t("refresh")}
            hint={t("refreshHint")}
            optional
            type="number"
            min={1}
            max={720}
            value={values.refreshHours}
            onChange={(refreshHours) => set({ refreshHours })}
            error={fields["rules.refreshHours"]}
          />
        </fieldset>
        <DialogActions onClose={onClose} disabled={save.busy} />
      </form>
    </Modal>
  );
}
