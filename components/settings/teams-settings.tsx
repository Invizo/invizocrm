"use client";

import { useState } from "react";
import { Card } from "@/components/invizo/ui/card";
import { askFirst } from "@/components/invizo/ui/confirm";
import { EmptyState } from "@/components/invizo/ui/empty-state";
import { TextField } from "@/components/invizo/ui/field";
import { Modal } from "@/components/invizo/ui/modal";
import { PageHeader } from "@/components/invizo/ui/page-header";
import { QueryState } from "@/components/invizo/ui/query-state";
import { RowMenu } from "@/components/invizo/ui/row-menu";
import { StatusPill } from "@/components/invizo/ui/status-pill";
import { BranchDialog } from "@/components/settings/branch-dialog";
import { DialogActions } from "@/components/settings/dialog-actions";
import { PickList } from "@/components/settings/pick-list";
import { ACCESS_KEYS, usePeople, useRoles, useTeams, type TeamRow } from "@/components/settings/queries";
import { request } from "@/lib/http/client";
import { useSave } from "@/lib/http/use-save";
import { useT } from "@/lib/i18n/client";

export function TeamsSettings() {
  const t = useT("settings");
  const c = useT("common");
  const [editing, setEditing] = useState<TeamRow | "new" | null>(null);
  const [branch, setBranch] = useState<TeamRow | null>(null);
  const query = useTeams();
  const roles = useRoles();
  const remove = useSave((id: string) => request(`/api/teams/${id}`, { method: "DELETE" }), {
    done: t("teamDeleted"),
    refresh: ACCESS_KEYS,
  });
  const end = useSave((id: string) => request(`/api/teams/${id}/branch`, { method: "DELETE" }), {
    done: t("branchEnded"),
    refresh: ACCESS_KEYS,
  });
  const add = (
    <button type="button" className="shell-btn" data-variant="primary" onClick={() => setEditing("new")}>
      {t("addTeam")}
    </button>
  );
  return (
    <>
      <PageHeader title={t("teams")} subtitle={t("teamsBody")} actions={query.data?.teams.length ? add : null} />
      <QueryState query={query} what={t("teams")}>
        {({ teams }) =>
          teams.length === 0 ? (
            <EmptyState title={t("teamsEmpty")} body={t("teamsEmptyBody")} action={add} />
          ) : (
            <Card>
              <ul className="ui-rows">
                {teams.map((team) => {
                  const given = roles.data?.roles.filter((role) => team.roleIds.includes(role.id)).map((role) => role.name);
                  return (
                    <li key={team.id}>
                      <span style={{ flex: 1, minWidth: 0 }}>
                        <strong style={{ fontWeight: 600, overflowWrap: "anywhere" }}>{team.name}</strong>
                        <span className="muted" style={{ display: "block", fontSize: 13 }}>
                          {t("memberCount", { count: team.memberIds.length })}
                          {given?.length ? `. ${t("teamGives", { roles: given.join(", ") })}` : null}
                        </span>
                      </span>
                      {team.branch ? (
                        <StatusPill tone="neutral">{t(team.branch.isDefault ? "defaultBranch" : "branch")}</StatusPill>
                      ) : null}
                      <RowMenu
                        label={t("actionsFor", { name: team.name })}
                        actions={[
                          { label: c("edit"), onSelect: () => setEditing(team) },
                          { label: t(team.branch ? "branchDetails" : "makeBranch"), onSelect: () => setBranch(team) },
                          ...(team.branch
                            ? [
                                {
                                  label: t("endBranch"),
                                  onSelect: () =>
                                    void askFirst(t("endBranchQuestion", { name: team.name }), t("endBranchDo"), "plain").then(
                                      (yes) => yes && end.run(team.id),
                                    ),
                                },
                              ]
                            : []),
                          {
                            label: c("delete"),
                            danger: true,
                            onSelect: () =>
                              void askFirst(t("deleteTeamQuestion", { name: team.name }), c("delete")).then(
                                (yes) => yes && remove.run(team.id),
                              ),
                          },
                        ]}
                      />
                    </li>
                  );
                })}
              </ul>
            </Card>
          )
        }
      </QueryState>
      {editing ? <TeamDialog team={editing === "new" ? null : editing} onClose={() => setEditing(null)} /> : null}
      {branch ? <BranchDialog team={branch} websites={query.data?.websites ?? []} onClose={() => setBranch(null)} /> : null}
    </>
  );
}

function TeamDialog({ team, onClose }: { team: TeamRow | null; onClose: () => void }) {
  const t = useT("settings");
  const [name, setName] = useState(team?.name ?? "");
  const [memberIds, setMemberIds] = useState(team?.memberIds ?? []);
  const [roleIds, setRoleIds] = useState(team?.roleIds ?? []);
  const people = usePeople();
  const roles = useRoles();
  const save = useSave(
    () =>
      request(team ? `/api/teams/${team.id}` : "/api/teams", {
        method: team ? "PATCH" : "POST",
        body: { name, memberIds, roleIds },
      }),
    { done: t("teamSaved"), refresh: ACCESS_KEYS, onDone: onClose, quiet: true },
  );
  return (
    <Modal title={t(team ? "editTeam" : "addTeam")} onClose={onClose} maxWidth={460}>
      <form
        className="ui-form"
        onSubmit={(event) => {
          event.preventDefault();
          void save.run();
        }}
      >
        <TextField
          label={t("teamName")}
          value={name}
          onChange={setName}
          required
          autoFocus
          error={save.fields.name ?? save.error?.message}
        />
        <QueryState query={people} what={t("people")} lines={3}>
          {(data) => (
            <PickList
              legend={t("people")}
              items={data.people.filter((person) => person.active || memberIds.includes(person.id))}
              chosen={memberIds}
              onChange={setMemberIds}
              empty=""
            />
          )}
        </QueryState>
        <QueryState query={roles} what={t("roles")} lines={3}>
          {(data) => (
            <PickList
              legend={t("teamRoles")}
              hint={t("teamRolesHint")}
              items={data.roles}
              chosen={roleIds}
              onChange={setRoleIds}
              empty={t("rolesNone")}
            />
          )}
        </QueryState>
        <DialogActions onClose={onClose} disabled={save.busy || !people.data || !roles.data} />
      </form>
    </Modal>
  );
}
