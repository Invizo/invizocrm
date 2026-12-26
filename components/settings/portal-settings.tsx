"use client";

import { useQuery } from "@tanstack/react-query";
import Link from "next/link";
import { useState } from "react";
import { usePortalWords } from "@/components/crm/properties/portals-card";
import { useFormat } from "@/components/invizo/layout/workspace-context";
import { Card } from "@/components/invizo/ui/card";
import { CardHeader } from "@/components/invizo/ui/card-header";
import { askFirst } from "@/components/invizo/ui/confirm";
import { EmptyState } from "@/components/invizo/ui/empty-state";
import { SelectField, TextField } from "@/components/invizo/ui/field";
import { Modal } from "@/components/invizo/ui/modal";
import { PageHeader } from "@/components/invizo/ui/page-header";
import { QueryState } from "@/components/invizo/ui/query-state";
import { RowMenu } from "@/components/invizo/ui/row-menu";
import { StatusPill } from "@/components/invizo/ui/status-pill";
import { Check } from "@/components/settings/check";
import { DialogActions } from "@/components/settings/dialog-actions";
import { useTeams } from "@/components/settings/queries";
import { request } from "@/lib/http/client";
import { useSave } from "@/lib/http/use-save";
import { useT } from "@/lib/i18n/client";
import type { PortalRow, PortalsView } from "@/lib/portals/shape";

const KEY = ["portals"];
const PATH = "/api/portals";

export function PortalSettings() {
  const t = useT("portals");
  const [editing, setEditing] = useState<PortalRow | "new" | null>(null);
  const query = useQuery({
    queryKey: KEY,
    queryFn: () => request<PortalsView>(PATH),
    refetchInterval: ({ state }) =>
      state.data?.connections.some((one) => one.ending || (one.waiting && one.testedAt && !one.paused)) ? 5_000 : false,
  });
  const add = (
    <button type="button" className="shell-btn" data-variant="primary" onClick={() => setEditing("new")}>
      {t("add")}
    </button>
  );
  return (
    <div className="crm-page">
      <PageHeader title={t("title")} subtitle={t("subtitle")} actions={query.data?.offered.length ? add : null} />
      <QueryState query={query} what={t("title")}>
        {(view) => (
          <>
            {view.offered.length ? (
              <>
                {view.offered.some((one) => one.own) ? null : (
                  <p className="ui-notice">
                    {t("noOwn")}{" "}
                    <Link className="link" href="/settings/listings">
                      {t("toFeed")}
                    </Link>
                  </p>
                )}
                {view.connections.length ? (
                  view.connections.map((one) => <Connection key={one.id} portal={one} onChange={() => setEditing(one)} />)
                ) : (
                  <Card>
                    <EmptyState title={t("none")} body={t("noneBody")} />
                  </Card>
                )}
              </>
            ) : (
              <Card>
                <EmptyState
                  title={t("noneOffered")}
                  body={t("noneOfferedBody")}
                  action={
                    <Link className="shell-btn" href="/settings/listings">
                      {t("toFeed")}
                    </Link>
                  }
                />
              </Card>
            )}
            {view.known.length ? (
              <Card>
                <CardHeader>{t("knownTitle")}</CardHeader>
                <ul className="ui-rows">
                  {view.known.map((one) => (
                    <li key={one.name} className="feed-row">
                      <div>
                        <strong>{one.name}</strong>
                        <p className="muted">{t(`known_${one.way}`)}</p>
                      </div>
                    </li>
                  ))}
                </ul>
              </Card>
            ) : null}
            {editing ? (
              <PortalDialog view={view} portal={editing === "new" ? null : editing} onClose={() => setEditing(null)} />
            ) : null}
          </>
        )}
      </QueryState>
    </div>
  );
}

function pillOf(portal: PortalRow) {
  if (portal.ending) return ["warning", "statusEnding"] as const;
  if (portal.error === "sign_in") return ["danger", "statusSignIn"] as const;
  if (!portal.testedAt) return ["warning", "statusTest"] as const;
  if (portal.paused) return ["warning", "statusPaused"] as const;
  if (portal.error === "down") return ["warning", "statusDown"] as const;
  return ["success", "statusOn"] as const;
}

function Connection({ portal, onChange }: { portal: PortalRow; onChange: () => void }) {
  const t = useT("portals");
  const format = useFormat();
  const words = usePortalWords();
  const path = `${PATH}/${portal.id}`;
  const act = useSave((action: string) => request(path, { method: "POST", body: { action } }), {
    done: (_, action) => t(action === "test" ? "tested" : action === "end" ? "ended" : "done"),
    refresh: [KEY],
  });
  const forget = useSave(() => request(path, { method: "DELETE" }), { done: t("forgotten"), refresh: [KEY] });
  const [tone, status] = pillOf(portal);
  const what = { name: portal.name, team: portal.team.name };
  return (
    <Card>
      <CardHeader
        actions={
          <>
            <StatusPill tone={tone}>{t(status)}</StatusPill>
            <RowMenu
              label={`${portal.name}, ${portal.team.name}`}
              actions={[
                ...(portal.ending
                  ? []
                  : [
                      { label: t("change"), onSelect: onChange },
                      ...(portal.testedAt
                        ? [
                            { label: t("testAgain"), onSelect: () => void act.run("test") },
                            {
                              label: t(portal.paused ? "resume" : "pause"),
                              onSelect: () => void act.run(portal.paused ? "resume" : "pause"),
                            },
                          ]
                        : []),
                      {
                        label: t("end"),
                        danger: true,
                        onSelect: () => void askFirst(t("endQuestion", what), t("end")).then((yes) => yes && act.run("end")),
                      },
                    ]),
                {
                  label: t("forget"),
                  danger: true,
                  onSelect: () => void askFirst(t("forgetQuestion", what), t("forget")).then((yes) => yes && forget.run()),
                },
              ]}
            />
          </>
        }
      >
        {portal.name}, {portal.team.name}
      </CardHeader>
      <div className="ui-card-body ui-form">
        {portal.error ? (
          <p className="ui-notice" data-tone={portal.error === "sign_in" ? "danger" : "warning"}>
            {portal.error === "sign_in" ? t("signIn") : t("downSince", { date: format.dateTime(portal.failingSince ?? "") })}
          </p>
        ) : null}
        {portal.testedAt || portal.ending ? (
          <p className="muted">
            {[
              t("live", { count: portal.live }),
              t("waiting", { count: portal.waiting }),
              portal.comparedAt ? t("compared", { date: format.dateTime(portal.comparedAt) }) : t("notCompared"),
            ].join(", ")}
          </p>
        ) : (
          <>
            <p>{t("testNeeded")}</p>
            <div className="ui-actions">
              <button type="button" className="shell-btn" disabled={act.busy} onClick={() => void act.run("test")}>
                {t("test")}
              </button>
            </div>
          </>
        )}
        {portal.others ? <p className="muted">{t("others", { count: portal.others })}</p> : null}
        {portal.problems.length ? <h3>{t("problems")}</h3> : null}
      </div>
      {portal.problems.length ? (
        <ul className="ui-rows">
          {portal.problems.map((one) => (
            <li key={one.propertyId} className="feed-row">
              <div>
                <Link className="link" href={`/properties/${one.propertyId}`}>
                  {one.name}
                </Link>
                {one.missing.length ? <p>{t("missingShort", { fields: words.fields(one.missing) })}</p> : null}
                {one.state === "refused" ? (
                  <p>{one.message ? t("refusedWith", { message: one.message }) : t("refusedPlain")}</p>
                ) : null}
                {one.difference ? <p>{words.difference(one.difference)}</p> : null}
              </div>
            </li>
          ))}
        </ul>
      ) : null}
    </Card>
  );
}

function PortalDialog({ view, portal, onClose }: { view: PortalsView; portal: PortalRow | null; onClose: () => void }) {
  const t = useT("portals");
  const teams = useTeams();
  const [key, setKey] = useState(portal?.adapter ?? view.offered[0]?.key ?? "");
  const [teamId, setTeam] = useState("");
  const [details, setDetails] = useState<Record<string, string>>(portal?.details ?? {});
  const [sourced, setSourced] = useState(portal?.sourced ?? false);
  const adapter = view.offered.find((one) => one.key === key);
  const taken = new Set(view.connections.filter((one) => one.adapter === key).map((one) => one.team.id));
  const free = (teams.data?.teams ?? []).filter((team) => !taken.has(team.id));
  const chosen = teamId || (free.length === 1 ? free[0].id : "");
  const save = useSave(
    () =>
      portal
        ? request(`${PATH}/${portal.id}`, { method: "PUT", body: { details, sourced } })
        : request(PATH, { method: "POST", body: { adapter: key, teamId: chosen, details, sourced } }),
    { done: t(portal ? "saved" : "added"), refresh: [KEY], onDone: onClose, quiet: true },
  );
  const noTeams = !portal && teams.data && !teams.data.teams.length;
  return (
    <Modal title={portal ? `${portal.name}, ${portal.team.name}` : t("add")} maxWidth={520} onClose={onClose}>
      {noTeams ? (
        <p>
          {t("noTeams")}{" "}
          <Link className="link" href="/settings/teams">
            {t("toTeams")}
          </Link>
        </p>
      ) : (
        <form
          className="ui-form"
          onSubmit={(event) => {
            event.preventDefault();
            void save.run();
          }}
        >
          {portal ? null : (
            <>
              <SelectField
                label={t("portal")}
                value={key}
                onChange={(next) => {
                  setKey(next);
                  setDetails({});
                }}
                options={view.offered.map((one) => ({
                  value: one.key,
                  label: one.own ? t("ownCountry", { name: one.name }) : one.name,
                }))}
              />
              <SelectField
                label={t("team")}
                hint={t("teamHint")}
                value={chosen}
                onChange={setTeam}
                error={save.fields.teamId}
                options={[
                  ...(chosen ? [] : [{ value: "", label: "" }]),
                  ...free.map((team) => ({ value: team.id, label: team.name })),
                ]}
              />
            </>
          )}
          {adapter?.details.map((detail) => (
            <TextField
              key={detail.name}
              label={detail.label}
              hint={portal && detail.secret ? t("secretKept") : detail.hint}
              type={detail.secret ? "password" : "text"}
              autoComplete="off"
              required={!(portal && detail.secret)}
              value={details[detail.name] ?? ""}
              onChange={(value) => setDetails((now) => ({ ...now, [detail.name]: value }))}
              error={save.fields[`details.${detail.name}`]}
            />
          ))}
          <Check label={t("sourced")} hint={t("sourcedHint")} checked={sourced} onChange={setSourced} />
          {save.error && !Object.keys(save.fields).length ? (
            <p className="ui-error" role="alert">
              {save.error.message}
            </p>
          ) : null}
          <DialogActions
            onClose={onClose}
            disabled={save.busy || (!portal && !teams.data && !teams.error)}
            label={t(portal ? "save" : "connect")}
          />
        </form>
      )}
    </Modal>
  );
}
