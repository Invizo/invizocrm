"use client";

import { useQuery } from "@tanstack/react-query";
import Link from "next/link";
import { useState } from "react";
import { useFormat } from "@/components/invizo/layout/workspace-context";
import { Card } from "@/components/invizo/ui/card";
import { CardHeader } from "@/components/invizo/ui/card-header";
import { askFirst } from "@/components/invizo/ui/confirm";
import { Field } from "@/components/invizo/ui/field";
import { Modal } from "@/components/invizo/ui/modal";
import { PageHeader } from "@/components/invizo/ui/page-header";
import { QueryState } from "@/components/invizo/ui/query-state";
import { StatusPill } from "@/components/invizo/ui/status-pill";
import { DialogActions } from "@/components/settings/dialog-actions";
import { FEED_TONES, FEEDS, FEEDS_KEY, SourceForm, whyFailed } from "@/components/settings/listing-sources";
import { ListingMatching, useFeedField, useFeedWord } from "@/components/settings/listing-matching";
import { request } from "@/lib/http/client";
import { useSave } from "@/lib/http/use-save";
import { useT } from "@/lib/i18n/client";
import type { ItemView, SourceView } from "@/lib/listings/sources";

const COUNTS = ["found", "unnamed", "added", "changed", "same", "held", "withdrawn"] as const;

/** One feed: whether it works, what waits for a person, and what the homes look like. */
export function ListingSource({ id }: { id: string }) {
  const t = useT("listings");
  const query = useQuery({
    queryKey: [...FEEDS_KEY, id],
    queryFn: () => request<SourceView>(`${FEEDS}/${id}`),
    refetchInterval: (state) => (state.state.data?.running ? 3000 : false),
  });
  return (
    <>
      <p>
        <Link href="/settings/listings">{t("back")}</Link>
      </p>
      <QueryState query={query} what={t("title")}>
        {(source) => <Feed source={source} />}
      </QueryState>
    </>
  );
}

function Feed({ source }: { source: SourceView }) {
  const t = useT("listings");
  const format = useFormat();
  const [open, setOpen] = useState<"edit" | "end" | null>(null);
  const [soon, setSoon] = useState(false);
  const path = `${FEEDS}/${source.id}`;
  // The import runs in the background, so the page looks again a little later.
  const later = () => {
    setSoon(true);
    setTimeout(() => setSoon(false), 20_000);
  };
  useQuery({
    queryKey: [...FEEDS_KEY, source.id],
    queryFn: () => request<SourceView>(path),
    refetchInterval: soon ? 2500 : false,
  });
  const act = useSave((body: Record<string, unknown>) => request(`${path}/act`, { method: "POST", body }), {
    refresh: [FEEDS_KEY],
    done: (_, { action }) =>
      t(
        ({ start: "started", pause: "paused", join: "joined", end: "ended", trust_server: "trusted" } as const)[
          action as "start"
        ] ?? "runStarted",
      ),
    onDone: (_, { action }) => {
      if (action !== "pause" && action !== "end") later();
    },
  });
  const ended = source.status === "ENDED";
  const total = source.homes;
  const reading = source.running || soon;
  const start = async () => {
    const question = [t("startQuestion", { count: total }), source.publish ? t("startPublic") : null].filter(Boolean).join(" ");
    if (await askFirst(question, t("start"), "plain")) void act.run({ action: "start" });
  };
  return (
    <>
      <PageHeader
        title={source.name}
        subtitle={[t(`kind_${source.kind}`), source.kind === "reso" ? null : t(`format_${source.format}`)]
          .filter(Boolean)
          .join(", ")}
        actions={
          ended ? null : (
            <>
              <button type="button" className="shell-btn" onClick={() => setOpen("edit")}>
                {t("edit")}
              </button>
              {source.kind === "upload" || source.status === "PAUSED" ? null : (
                <button
                  type="button"
                  className="shell-btn"
                  disabled={act.busy || reading}
                  onClick={() => void act.run({ action: "run" })}
                >
                  {t("run")}
                </button>
              )}
              {source.status === "DRAFT" ? (
                <button
                  type="button"
                  className="shell-btn"
                  data-variant="primary"
                  disabled={act.busy || !total}
                  onClick={() => void start()}
                >
                  {t("start")}
                </button>
              ) : null}
            </>
          )
        }
      />
      <Card>
        <CardHeader actions={<StatusPill tone={FEED_TONES[source.status]}>{t(`status_${source.status}`)}</StatusPill>}>
          {t("homes", { count: source.homes })}
        </CardHeader>
        <div className="ui-card-body ui-form">
          {ended ? <p>{t("endedBody")}</p> : null}
          {source.error && !reading ? (
            <div className="ui-notice" data-tone="danger" role="status">
              <p>{whyFailed(t, source.error)}</p>
              {source.error.startsWith("many_gone") ? (
                <button
                  type="button"
                  className="shell-btn"
                  data-size="sm"
                  disabled={act.busy}
                  onClick={async () => {
                    if (await askFirst(t("forceQuestion"), t("force"))) void act.run({ action: "force" });
                  }}
                >
                  {t("force")}
                </button>
              ) : null}
              {source.error.startsWith("host_changed") ? (
                <button
                  type="button"
                  className="shell-btn"
                  data-size="sm"
                  disabled={act.busy}
                  onClick={async () => {
                    if (await askFirst(t("trustQuestion"), t("trust"))) void act.run({ action: "trust_server" });
                  }}
                >
                  {t("trust")}
                </button>
              ) : null}
            </div>
          ) : null}
          <p role="status">
            {reading
              ? t("running")
              : [
                  source.lastGoodAt ? t("lastGood", { date: format.dateTime(source.lastGoodAt) }) : t("neverRead"),
                  source.nextRunAt ? t("nextRun", { date: format.dateTime(source.nextRunAt) }) : null,
                ]
                  .filter(Boolean)
                  .join(". ")}
          </p>
          {source.status === "DRAFT" && total ? <p className="muted">{t("startHint")}</p> : null}
          {source.kind === "upload" && !ended ? <Upload path={path} onSent={later} /> : null}
          {ended ? null : (
            <div className="ui-actions">
              {source.status === "ACTIVE" ? (
                <button type="button" className="shell-btn" disabled={act.busy} onClick={() => void act.run({ action: "pause" })}>
                  {t("pause")}
                </button>
              ) : null}
              {source.status === "PAUSED" ? (
                <button type="button" className="shell-btn" disabled={act.busy} onClick={() => void act.run({ action: "start" })}>
                  {t("resume")}
                </button>
              ) : null}
              <button type="button" className="shell-btn" disabled={act.busy} onClick={() => setOpen("end")}>
                {t("end")}
              </button>
            </div>
          )}
        </div>
      </Card>
      {ended ? null : <ListingMatching key={JSON.stringify([source.mapping, source.unknown])} source={source} onSaved={later} />}
      {source.waiting.length ? (
        <Card>
          <CardHeader>{t("waiting")}</CardHeader>
          <p className="ui-card-body">{t("waitingBody")}</p>
          <ul className="ui-rows">
            {source.waiting.map((item) => (
              <li key={item.id} className="feed-row">
                <Waiting item={item} />
                {item.knownId ? (
                  <button
                    type="button"
                    className="shell-btn"
                    data-size="sm"
                    disabled={act.busy}
                    onClick={async () => {
                      if (await askFirst(t("joinQuestion"), t("joinKnown"), "plain"))
                        void act.run({ action: "join", itemId: item.id });
                    }}
                  >
                    {t("joinKnown")}
                  </button>
                ) : null}
              </li>
            ))}
          </ul>
        </Card>
      ) : null}
      {source.ready.length ? <Ready items={source.ready} /> : null}
      <Card>
        <CardHeader>{t("runs")}</CardHeader>
        {source.runs.length ? (
          <ul className="ui-rows">
            {source.runs.map((run) => (
              <li key={run.id} className="feed-row">
                <div>
                  <strong>
                    {t("runBy", {
                      date: format.dateTime(run.at),
                      name: run.byName === "Schedule" ? t("bySchedule") : run.byName,
                    })}
                  </strong>
                  <p className="muted">
                    {run.error
                      ? whyFailed(t, run.error)
                      : COUNTS.filter((key) => run.counts[key])
                          .map((key) => t(`count_${key}`, { count: run.counts[key]! }))
                          .join(", ")}
                  </p>
                </div>
                <StatusPill tone={run.status === "DONE" ? "success" : run.status === "FAILED" ? "danger" : "info"}>
                  {t(`run_${run.status as "DONE"}`)}
                </StatusPill>
              </li>
            ))}
          </ul>
        ) : (
          <p className="ui-card-body muted">{t("noRuns")}</p>
        )}
      </Card>
      {open === "edit" ? <SourceForm source={source} onClose={() => setOpen(null)} /> : null}
      {open === "end" ? (
        <EndDialog
          name={source.name}
          busy={act.busy}
          onClose={() => setOpen(null)}
          onEnd={(homes) => act.run({ action: "end", homes })}
        />
      ) : null}
    </>
  );
}

function Upload({ path, onSent }: { path: string; onSent: () => void }) {
  const t = useT("listings");
  const [round, setRound] = useState(0);
  const send = useSave((file: File) => request(`${path}/file`, { method: "POST", body: file }), {
    done: t("uploaded"),
    refresh: [FEEDS_KEY],
    quiet: true,
    onDone: () => {
      setRound(round + 1);
      onSent();
    },
  });
  return (
    <Field label={t("upload")} hint={t("uploadHint")} error={send.error?.message}>
      {(ids) => (
        <input
          key={round}
          {...ids}
          type="file"
          className="ui-input"
          accept=".xml,.json,.csv,.txt,.tsv,.blm,.zip"
          disabled={send.busy}
          onChange={(event) => {
            const file = event.target.files?.[0];
            if (file) void send.run(file);
          }}
        />
      )}
    </Field>
  );
}

function Waiting({ item }: { item: ItemView }) {
  const t = useT("listings");
  const labelOf = useFeedField();
  const property = item.propertyId ?? item.knownId;
  return (
    <div>
      <strong>{item.label}</strong> <span className="muted">{item.externalId}</span>
      <ul className="feed-problems">
        {item.problems.map(({ field, code, value }, index) => (
          <li key={index}>{t(`problem_${code}` as "problem_missing", { field: labelOf(field), value: value ?? "" })}</li>
        ))}
      </ul>
      {property ? <Link href={`/properties/${property}`}>{t("openKnown")}</Link> : null}
    </div>
  );
}

function Ready({ items }: { items: SourceView["ready"] }) {
  const t = useT("listings");
  const labelOf = useFeedField();
  const wordOf = useFeedWord();
  return (
    <Card>
      <CardHeader>{t("ready")}</CardHeader>
      <p className="ui-card-body">{t("readyBody")}</p>
      <ul className="ui-rows">
        {items.map((item) => (
          <li key={item.id}>
            <details>
              <summary>
                <strong>{item.label}</strong> <span className="muted">{item.externalId}</span>
              </summary>
              <dl className="crm-facts">
                {Object.entries(item.facts).map(([field, value]) => (
                  <div key={field} style={{ display: "contents" }}>
                    <dt>{labelOf(field)}</dt>
                    <dd>{wordOf(field, value)}</dd>
                  </div>
                ))}
              </dl>
              {item.propertyId ? <Link href={`/properties/${item.propertyId}`}>{t("openKnown")}</Link> : null}
            </details>
          </li>
        ))}
      </ul>
    </Card>
  );
}

function EndDialog({
  name,
  busy,
  onClose,
  onEnd,
}: {
  name: string;
  busy: boolean;
  onClose: () => void;
  onEnd: (homes: "keep" | "withdraw") => Promise<unknown>;
}) {
  const t = useT("listings");
  const [homes, setHomes] = useState<"keep" | "withdraw">("keep");
  return (
    <Modal title={t("endTitle", { name })} onClose={onClose}>
      <form
        className="ui-form"
        onSubmit={async (event) => {
          event.preventDefault();
          await onEnd(homes);
          onClose();
        }}
      >
        <p>{t("endBody")}</p>
        {(["keep", "withdraw"] as const).map((value) => (
          <label key={value} className="ui-check">
            <input type="radio" name="homes" checked={homes === value} onChange={() => setHomes(value)} />
            <span>
              {t(`end_${value}`)}
              <span className="ui-hint" style={{ display: "block" }}>
                {t(`end_${value}_hint`)}
              </span>
            </span>
          </label>
        ))}
        <DialogActions onClose={onClose} disabled={busy} label={t("end")} tone="danger" />
      </form>
    </Modal>
  );
}
