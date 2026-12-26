"use client";

import { useQuery } from "@tanstack/react-query";
import { useState } from "react";
import { useFormat } from "@/components/invizo/layout/workspace-context";
import { Card } from "@/components/invizo/ui/card";
import { CardHeader } from "@/components/invizo/ui/card-header";
import { Field, SelectField, TextField } from "@/components/invizo/ui/field";
import { LoadError } from "@/components/invizo/ui/load-error";
import { Modal } from "@/components/invizo/ui/modal";
import { StatusPill } from "@/components/invizo/ui/status-pill";
import { DialogActions } from "@/components/settings/dialog-actions";
import { request } from "@/lib/http/client";
import { useSave } from "@/lib/http/use-save";
import { useT } from "@/lib/i18n/client";
import type { ConsentState } from "@/lib/records/consent";

export const useConsent = (path: string, enabled = true) =>
  useQuery({
    queryKey: ["consent", path],
    queryFn: () => request<{ channels: ConsentState[] }>(`${path}/consent`),
    enabled,
  });

/** Whether this person may be contacted, per channel, with where that came from. */
export function ConsentCard({ path, mayEdit }: { path: string; mayEdit: boolean }) {
  const t = useT("records");
  const c = useT("common");
  const format = useFormat();
  const consent = useConsent(path);
  const [changing, setChanging] = useState<ConsentState | null>(null);
  return (
    <Card>
      <CardHeader>{t("consent")}</CardHeader>
      {consent.isError && !consent.data ? (
        <LoadError message={c("loadFailed", { what: t("consent") })} onRetry={() => void consent.refetch()} />
      ) : !consent.data ? (
        <p className="crm-pad" role="status">
          {c("loading")}
        </p>
      ) : (
        <ul className="ui-rows">
          {consent.data.channels.map((state) => (
            <li key={state.channel}>
              <span style={{ flex: 1, minWidth: 140 }}>
                {t(`channel_${state.channel}`)}{" "}
                <StatusPill tone={state.allowed === null ? "neutral" : state.allowed ? "success" : "danger"}>
                  {t(state.allowed === null ? "consentUnknown" : state.allowed ? "consentAllowed" : "consentRefused")}
                </StatusPill>
                {state.problem ? (
                  <span className="ui-error" style={{ display: "block" }}>
                    {t(`consentProblem_${state.problem}`)}
                  </span>
                ) : null}
                {state.channel === "WHATSAPP" && state.allowed === null ? (
                  <span className="ui-hint" style={{ display: "block" }}>
                    {t("consentWhatsappHint")}
                  </span>
                ) : null}
                {state.at ? (
                  <span className="ui-hint" style={{ display: "block" }}>
                    {t("consentFrom", { source: state.source ?? "", by: state.by ?? "", date: format.date(state.at) })}
                    {state.wording ? <q style={{ display: "block" }}>{state.wording}</q> : null}
                  </span>
                ) : null}
              </span>
              {mayEdit ? (
                <button
                  type="button"
                  className="shell-btn"
                  data-size="sm"
                  aria-label={`${t("consentChange")}: ${t(`channel_${state.channel}`)}`}
                  onClick={() => setChanging(state)}
                >
                  {t("consentChange")}
                </button>
              ) : null}
            </li>
          ))}
        </ul>
      )}
      {changing ? <ConsentDialog path={path} state={changing} onClose={() => setChanging(null)} /> : null}
    </Card>
  );
}

function ConsentDialog({ path, state, onClose }: { path: string; state: ConsentState; onClose: () => void }) {
  const t = useT("records");
  const [allowed, setAllowed] = useState(state.allowed === false ? "true" : "false");
  const [source, setSource] = useState("");
  const [wording, setWording] = useState("");
  const save = useSave(
    () =>
      request(`${path}/consent`, {
        body: { channel: state.channel, allowed: allowed === "true", source, wording: wording || null },
      }),
    { quiet: true, done: t("consentSaved"), refresh: [["consent"], ["timeline", path]], onDone: onClose },
  );
  return (
    <Modal title={`${t("consent")}: ${t(`channel_${state.channel}`)}`} onClose={onClose}>
      <form
        className="ui-form"
        onSubmit={(event) => {
          event.preventDefault();
          void save.run();
        }}
      >
        <SelectField
          label={t(`channel_${state.channel}`)}
          hint={t("consentBody")}
          value={allowed}
          onChange={setAllowed}
          options={[
            { value: "true", label: t("consentAllowed") },
            { value: "false", label: t("consentRefused") },
          ]}
        />
        <TextField
          label={t("consentSource")}
          hint={t("consentSourceHint")}
          value={source}
          onChange={setSource}
          maxLength={200}
          error={save.fields.source ?? (save.error && !save.fields.source ? save.error.message : undefined)}
        />
        <Field label={t("consentWording")} optional>
          {(ids) => (
            <textarea
              {...ids}
              className="ui-input"
              value={wording}
              maxLength={2000}
              onChange={(e) => setWording(e.target.value)}
            />
          )}
        </Field>
        <DialogActions onClose={onClose} disabled={save.busy} />
      </form>
    </Modal>
  );
}
