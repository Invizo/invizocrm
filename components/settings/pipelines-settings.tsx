"use client";

import { useQuery } from "@tanstack/react-query";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useState } from "react";
import { X } from "lucide-react";
import { Card } from "@/components/invizo/ui/card";
import { CardHeader } from "@/components/invizo/ui/card-header";
import { TextField } from "@/components/invizo/ui/field";
import { Modal } from "@/components/invizo/ui/modal";
import { PageHeader } from "@/components/invizo/ui/page-header";
import { RowMenu } from "@/components/invizo/ui/row-menu";
import { DialogActions } from "@/components/settings/dialog-actions";
import type { PipelineRow } from "@/lib/deals/pipelines";
import { request } from "@/lib/http/client";
import { useSave } from "@/lib/http/use-save";
import { useT } from "@/lib/i18n/client";

type Pipelines = { pipelines: PipelineRow[]; lostReasons: string[] };

export function PipelinesSettings({ initial }: { initial: Pipelines }) {
  const t = useT("deals");
  const [adding, setAdding] = useState(false);
  const { data } = useQuery({
    queryKey: ["pipelines"],
    queryFn: () => request<Pipelines>("/api/pipelines"),
    initialData: initial,
  });
  const refresh = [["pipelines"], ["board"]];
  const order = useSave((ids: string[]) => request("/api/pipelines/order", { method: "PUT", body: { ids } }), { refresh });
  const archive = useSave(
    ({ id, archived }: { id: string; name: string; archived: boolean }) =>
      request(`/api/pipelines/${id}`, { method: "PATCH", body: { archived } }),
    { refresh, done: (_, { name, archived }) => t(archived ? "pipelineArchivedDone" : "pipelineRestoredDone", { name }) },
  );
  const used = data.pipelines.filter((pipeline) => !pipeline.archived);
  const swap = (index: number, by: 1 | -1) => {
    const ids = used.map((pipeline) => pipeline.id);
    [ids[index], ids[index + by]] = [ids[index + by], ids[index]];
    void order.run(ids);
  };
  return (
    <>
      <PageHeader
        title={t("pipelines")}
        subtitle={t("pipelinesBody")}
        actions={
          <button type="button" className="shell-btn" data-variant="primary" onClick={() => setAdding(true)}>
            {t("pipelineAdd")}
          </button>
        }
      />
      <Card>
        <ul className="ui-rows">
          {data.pipelines.map((pipeline, index) => (
            <li key={pipeline.id} className="pipeline-row">
              <div>
                <Link className="link" href={`/settings/pipelines/${pipeline.id}`}>
                  {pipeline.name}
                </Link>
                <p>{pipeline.archived ? t("pipelineArchived") : pipeline.stages.map((stage) => stage.name).join(", ")}</p>
              </div>
              <RowMenu
                label={t("pipelineActions", { name: pipeline.name })}
                actions={[
                  ...(!pipeline.archived && index > 0 ? [{ label: t("pipelineMenu_up"), onSelect: () => swap(index, -1) }] : []),
                  ...(!pipeline.archived && index < used.length - 1
                    ? [{ label: t("pipelineMenu_down"), onSelect: () => swap(index, 1) }]
                    : []),
                  {
                    label: t(pipeline.archived ? "pipelineMenu_restore" : "pipelineMenu_archive"),
                    onSelect: () => void archive.run({ id: pipeline.id, name: pipeline.name, archived: !pipeline.archived }),
                  },
                ]}
              />
            </li>
          ))}
        </ul>
      </Card>
      <LostReasons initial={initial.lostReasons} />
      {adding ? <AddPipeline onClose={() => setAdding(false)} /> : null}
    </>
  );
}

function AddPipeline({ onClose }: { onClose: () => void }) {
  const t = useT("deals");
  const router = useRouter();
  const [name, setName] = useState("");
  const save = useSave(() => request<{ id: string }>("/api/pipelines", { body: { name } }), {
    quiet: true,
    done: t("pipelineAdded"),
    refresh: [["pipelines"]],
    onDone: ({ id }) => router.push(`/settings/pipelines/${id}`),
  });
  return (
    <Modal title={t("pipelineAdd")} onClose={onClose}>
      <form
        className="ui-form"
        noValidate
        onSubmit={(event) => {
          event.preventDefault();
          void save.run();
        }}
      >
        <TextField
          label={t("pipelineName")}
          value={name}
          maxLength={60}
          onChange={setName}
          error={save.fields.name ?? save.error?.message}
        />
        <DialogActions onClose={onClose} label={t("pipelineAdd")} disabled={save.busy} />
      </form>
    </Modal>
  );
}

function LostReasons({ initial }: { initial: string[] }) {
  const t = useT("deals");
  const c = useT("common");
  const [rows, setRows] = useState(() => initial.map((text, key) => ({ key, text })));
  const [nextKey, setNextKey] = useState(rows.length);
  const save = useSave(
    () =>
      request("/api/lost-reasons", {
        method: "PUT",
        body: { reasons: rows.map((row) => row.text.trim()).filter(Boolean) },
      }),
    { quiet: true, done: t("reasonsSaved"), refresh: [["pipelines"]] },
  );
  return (
    <Card>
      <CardHeader>{t("reasonsTitle")}</CardHeader>
      <form
        className="ui-card-body ui-form"
        noValidate
        onSubmit={(event) => {
          event.preventDefault();
          void save.run();
        }}
      >
        <p className="ui-hint">{t("reasonsBody")}</p>
        <ul className="reason-list">
          {rows.map((row) => (
            <li key={row.key}>
              <input
                className="ui-input"
                aria-label={t("reason")}
                value={row.text}
                maxLength={100}
                onChange={(event) =>
                  setRows(rows.map((other) => (other.key === row.key ? { ...other, text: event.target.value } : other)))
                }
              />
              <button
                type="button"
                className="shell-icon-btn"
                data-variant="ghost"
                aria-label={t("removeNamed", { name: row.text })}
                onClick={() => setRows(rows.filter((other) => other.key !== row.key))}
              >
                <X size={18} strokeWidth={1.75} aria-hidden />
              </button>
            </li>
          ))}
        </ul>
        {save.error ? (
          <p role="alert" className="ui-error">
            {save.fields.reasons ?? save.error.message}
          </p>
        ) : null}
        <div className="ui-actions">
          <button type="submit" className="shell-btn" data-variant="primary" disabled={save.busy}>
            {c("save")}
          </button>
          <button
            type="button"
            className="shell-btn"
            onClick={() => {
              setRows([...rows, { key: nextKey, text: "" }]);
              setNextKey(nextKey + 1);
            }}
          >
            {t("reasonAdd")}
          </button>
        </div>
      </form>
    </Card>
  );
}
