"use client";

import { SelectField } from "@/components/invizo/ui/field";
import { PickList } from "@/components/settings/pick-list";
import type { RolesData, TeamRow } from "@/components/settings/queries";
import { useT } from "@/lib/i18n/client";

export type Membership = {
  kind: "ADMIN" | "REGULAR";
  roleIds: string[];
  teamIds: string[];
  defaultTeamId: string | null;
};

/** What a person is in the workspace: kind, roles and teams. For inviting and for changing. */
export function MembershipFields({
  value,
  onChange,
  roles,
  teams,
  fields,
}: {
  value: Membership;
  onChange: (next: Membership) => void;
  roles: RolesData;
  teams: TeamRow[];
  fields: Record<string, string>;
}) {
  const t = useT("settings");
  const s = useT("shell");
  const c = useT("common");
  const baseline = roles.roles.find((role) => role.baseline);
  const mine = teams.filter((team) => value.teamIds.includes(team.id));
  return (
    <>
      <SelectField
        label={t("kind")}
        hint={t(`kindHint${value.kind}`)}
        value={value.kind}
        onChange={(kind) => onChange({ ...value, kind: kind as Membership["kind"] })}
        options={(["REGULAR", "ADMIN"] as const).map((kind) => ({ value: kind, label: s(`kind${kind}`) }))}
        error={fields.kind}
      />
      {value.kind === "REGULAR" ? (
        <PickList
          legend={t("roles")}
          hint={baseline ? t("rolesHintBaseline", { name: baseline.name }) : t("rolesHint")}
          items={roles.roles.filter((role) => !role.baseline || value.roleIds.includes(role.id))}
          chosen={value.roleIds}
          onChange={(roleIds) => onChange({ ...value, roleIds })}
          empty={t("rolesNone")}
        />
      ) : null}
      <PickList
        legend={t("teams")}
        items={teams}
        chosen={value.teamIds}
        onChange={(teamIds) =>
          onChange({
            ...value,
            teamIds,
            defaultTeamId: value.defaultTeamId && teamIds.includes(value.defaultTeamId) ? value.defaultTeamId : null,
          })
        }
        empty={t("teamsNone")}
      />
      {mine.length ? (
        <SelectField
          label={t("defaultTeam")}
          hint={t("defaultTeamHint")}
          value={value.defaultTeamId ?? ""}
          onChange={(id) => onChange({ ...value, defaultTeamId: id || null })}
          options={[{ value: "", label: c("none") }, ...mine.map((team) => ({ value: team.id, label: team.name }))]}
          error={fields.defaultTeamId}
        />
      ) : null}
    </>
  );
}
