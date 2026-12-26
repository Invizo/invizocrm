"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useQuery } from "@tanstack/react-query";
import { useState } from "react";
import { usePipelines } from "@/components/crm/deals/shared";
import { useColleagues } from "@/components/crm/records/shared";
import { useOffers } from "@/components/invizo/layout/workspace-context";
import { SelectField, TextField } from "@/components/invizo/ui/field";
import { Modal } from "@/components/invizo/ui/modal";
import { useToast } from "@/components/invizo/ui/toast";
import { DialogActions } from "@/components/settings/dialog-actions";
import { messageOf, request, RequestError } from "@/lib/http/client";
import { useSave } from "@/lib/http/use-save";
import { useT } from "@/lib/i18n/client";
import type { Match } from "@/lib/records/duplicates";
import type { RecordView } from "@/lib/records/engine";

/**
 * Turns a lead into a contact, and into a request, a property or a deal when wanted. When the person is already known,
 * asks before making a second one.
 */
export function ConvertButton({ record }: { record: RecordView }) {
  const t = useT("records");
  const c = useT("common");
  const router = useRouter();
  const offers = useOffers();
  const notify = useToast();
  const [busy, setBusy] = useState(false);
  const [asking, setAsking] = useState(false);
  const [matches, setMatches] = useState<Match[] | null>(null);
  const [fields, setFields] = useState<Record<string, string>>({});
  // What else the lead becomes. Nothing is made without being asked for.
  const [withRequest, setRequest] = useState(false);
  const [home, setHome] = useState<{ name: string; area: string } | null>(null);
  const [pipelineId, setPipeline] = useState<string | null>(null);
  const mayDeal = offers("deal:create");
  const pipelines = usePipelines(asking && mayDeal).data?.pipelines.filter((pipeline) => !pipeline.archived) ?? [];
  if (record.contactId)
    return (
      <Link className="shell-btn" href={`/contacts/${record.contactId}`}>
        {t("convertedTo")}
      </Link>
    );
  if (!record.can.edit || !offers("contact:create")) return null;
  const convert = async (contactId?: string | null) => {
    setBusy(true);
    setFields({});
    try {
      const made = await request<{ contactId: string }>(`/api/leads/${record.id}/convert`, {
        body: {
          contactId,
          request: withRequest,
          ...(home && { property: { name: home.name, area: home.area || null } }),
          ...(pipelineId && { deal: { pipelineId } }),
        },
      });
      notify(t("converted"));
      router.push(`/contacts/${made.contactId}`);
    } catch (error) {
      if (error instanceof RequestError && error.code === "contact_exists") setMatches(error.details.matches as Match[]);
      else if (error instanceof RequestError && Object.keys(error.fields).length) {
        setMatches(null);
        setFields(error.fields);
      } else notify(messageOf(error), "error");
    } finally {
      setBusy(false);
    }
  };
  const close = () => {
    setAsking(false);
    setMatches(null);
  };
  const choose = (label: string, checked: boolean, onChange: (checked: boolean) => void) => (
    <label className="ui-check">
      <input type="checkbox" checked={checked} onChange={(event) => onChange(event.target.checked)} />
      {label}
    </label>
  );
  const others = [offers("request:create"), offers("property:create"), mayDeal && pipelines.length > 0];
  return (
    <>
      <button type="button" className="shell-btn" onClick={() => setAsking(true)}>
        {t("convert")}
      </button>
      {matches ? (
        <Modal key="matches" title={t("convertFound")} onClose={close}>
          <p>{t("convertFoundBody")}</p>
          <ul className="ui-rows">
            {matches.map((match) => (
              <li key={match.id}>
                <span style={{ flex: 1, minWidth: 140 }}>{t("duplicateBody", { name: match.name, through: match.through })}</span>
                <button
                  type="button"
                  className="shell-btn"
                  data-variant="primary"
                  disabled={busy}
                  onClick={() => void convert(match.id)}
                >
                  {t("convertLink", { name: match.name })}
                </button>
              </li>
            ))}
          </ul>
          <div className="ui-actions" data-align="end">
            <button type="button" className="shell-btn" onClick={close}>
              {c("cancel")}
            </button>
            <button type="button" className="shell-btn" disabled={busy} onClick={() => void convert(null)}>
              {t("convertNew")}
            </button>
          </div>
        </Modal>
      ) : asking ? (
        <Modal key="asking" title={t("convert")} onClose={close}>
          <form
            className="ui-form"
            noValidate
            onSubmit={(event) => {
              event.preventDefault();
              void convert();
            }}
          >
            <p style={{ margin: 0 }}>{t("convertBody")}</p>
            {others.some(Boolean) ? (
              <fieldset className="crm-plain convert-also">
                <legend className="crm-heading">{t("convertAlso")}</legend>
                {others[0] ? choose(t("convertRequest"), withRequest, setRequest) : null}
                {others[1]
                  ? choose(t("convertProperty"), home !== null, (checked) => setHome(checked ? { name: "", area: "" } : null))
                  : null}
                {home ? (
                  <div className="ui-form-row">
                    <TextField
                      label={t("convertPropertyName")}
                      value={home.name}
                      onChange={(name) => setHome({ ...home, name })}
                      error={fields["property.name"]}
                    />
                    <TextField
                      label={t("convertPropertyArea")}
                      optional
                      value={home.area}
                      onChange={(area) => setHome({ ...home, area })}
                      error={fields["property.area"]}
                    />
                  </div>
                ) : null}
                {others[2]
                  ? choose(t("convertDeal"), pipelineId !== null, (checked) => setPipeline(checked ? pipelines[0].id : null))
                  : null}
                {pipelineId && pipelines.length > 1 ? (
                  <SelectField
                    label={t("convertPipeline")}
                    value={pipelineId}
                    onChange={setPipeline}
                    options={pipelines.map((pipeline) => ({ value: pipeline.id, label: pipeline.name }))}
                  />
                ) : null}
              </fieldset>
            ) : null}
            <DialogActions onClose={close} label={t("convertDo")} disabled={busy} />
          </form>
        </Modal>
      ) : null}
    </>
  );
}

/** Finds the other contact, asks which value stays where the two differ, and merges. */
export function MergeDialog({ record, onClose, onMerged }: { record: RecordView; onClose: () => void; onMerged: () => void }) {
  const t = useT("records");
  const colleagues = useColleagues();
  const [typed, setTyped] = useState("");
  const [other, setOther] = useState<RecordView | null>(null);
  const [fromOther, setFromOther] = useState<string[]>([]);
  const wanted = typed.trim();
  const found = useQuery({
    queryKey: ["merge-search", wanted],
    queryFn: () => request<{ rows: RecordView[] }>(`/api/records/contacts?${new URLSearchParams({ q: wanted })}`),
    enabled: wanted.length > 1,
  });
  const merge = useSave(() => request("/api/contacts/merge", { body: { keepId: record.id, otherId: other!.id, fromOther } }), {
    done: t("merged"),
    onDone: onMerged,
  });
  const nameOf = (id: string | null) => colleagues.data?.people.find((person) => person.id === id)?.name ?? "";
  const choices = other
    ? [
        { field: "name", label: t("name"), mine: record.name, theirs: other.name },
        {
          field: "address",
          label: t("address"),
          mine: String(record.values.address ?? ""),
          theirs: String(other.values.address ?? ""),
        },
        { field: "assignedToId", label: t("assignedTo"), mine: nameOf(record.assignedToId), theirs: nameOf(other.assignedToId) },
      ].filter((choice) => choice.mine && choice.theirs && choice.mine !== choice.theirs)
    : [];
  return (
    <Modal title={t("merge")} onClose={onClose}>
      <form
        className="ui-form"
        onSubmit={(event) => {
          event.preventDefault();
          if (other) void merge.run();
        }}
      >
        <p style={{ margin: 0 }}>{t("mergeBody", { name: record.name })}</p>
        {other ? (
          <p style={{ margin: 0 }}>
            <strong>{other.name}</strong>{" "}
            <button type="button" className="link" onClick={() => setOther(null)}>
              {t("consentChange")}
            </button>
          </p>
        ) : (
          <>
            <TextField label={t("mergeFind")} value={typed} onChange={setTyped} autoComplete="off" />
            <ul className="crm-choices" hidden={!found.data}>
              {(found.data?.rows ?? [])
                .filter((row) => row.id !== record.id)
                .slice(0, 6)
                .map((row) => (
                  <li key={row.id}>
                    <button type="button" className="shell-menu-item" onClick={() => setOther(row)}>
                      {row.name}
                      <span className="muted">
                        {[row.values.phones, row.values.emails].flat().filter(Boolean).slice(0, 2).join(", ")}
                      </span>
                    </button>
                  </li>
                ))}
            </ul>
          </>
        )}
        {choices.map((choice) => (
          <SelectField
            key={choice.field}
            label={t("mergeKeep", { field: choice.label.toLowerCase() })}
            value={fromOther.includes(choice.field) ? "other" : "mine"}
            onChange={(next) =>
              setFromOther(next === "other" ? [...fromOther, choice.field] : fromOther.filter((field) => field !== choice.field))
            }
            options={[
              { value: "mine", label: choice.mine },
              { value: "other", label: choice.theirs },
            ]}
          />
        ))}
        <DialogActions onClose={onClose} label={t("mergeDo")} tone="danger" disabled={!other || merge.busy} />
      </form>
    </Modal>
  );
}
