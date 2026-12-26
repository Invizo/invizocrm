"use client";

import Link from "next/link";
import { Card } from "@/components/invizo/ui/card";
import { CardHeader } from "@/components/invizo/ui/card-header";
import { askFirst } from "@/components/invizo/ui/confirm";
import { EmptyState } from "@/components/invizo/ui/empty-state";
import { SelectField } from "@/components/invizo/ui/field";
import { PageHeader } from "@/components/invizo/ui/page-header";
import { QueryState } from "@/components/invizo/ui/query-state";
import { ACCESS_KEYS, useRoles, type RolesData } from "@/components/settings/queries";
import { request } from "@/lib/http/client";
import { useSave } from "@/lib/http/use-save";
import { useT } from "@/lib/i18n/client";
import type { RoleRow } from "@/lib/workspace/roles";

export function RolesSettings() {
  const t = useT("settings");
  const query = useRoles();
  const add = (
    <Link className="shell-btn" data-variant="primary" href="/settings/roles/new">
      {t("addRole")}
    </Link>
  );
  return (
    <>
      <PageHeader title={t("roles")} subtitle={t("rolesBody")} actions={query.data?.roles.length ? add : null} />
      <QueryState query={query} what={t("roles")}>
        {(data) =>
          data.roles.length ? (
            <>
              <RoleList roles={data.roles} />
              <Everyone data={data} />
            </>
          ) : (
            <EmptyState title={t("rolesEmpty")} body={t("rolesEmptyBody")} action={add} />
          )
        }
      </QueryState>
    </>
  );
}

function RoleList({ roles }: { roles: RoleRow[] }) {
  const t = useT("settings");
  const c = useT("common");
  const remove = useSave((id: string) => request(`/api/roles/${id}`, { method: "DELETE" }), {
    done: t("roleDeleted"),
    refresh: ACCESS_KEYS,
  });
  const usedBy = (role: RoleRow) =>
    [
      role.baseline && t("roleForEveryone"),
      role.people > 0 && t("memberCount", { count: role.people }),
      role.teams > 0 && t("teamCount", { count: role.teams }),
    ]
      .filter(Boolean)
      .join(", ") || t("roleUnused");
  return (
    <Card>
      <ul className="ui-rows">
        {roles.map((role) => (
          <li key={role.id}>
            <span style={{ flex: 1, minWidth: 160 }}>
              <Link className="link" href={`/settings/roles/${role.id}`} style={{ fontWeight: 600, overflowWrap: "anywhere" }}>
                {role.name}
              </Link>
              <span className="muted" style={{ display: "block", fontSize: 13 }}>
                {usedBy(role)}
              </span>
            </span>
            <Link className="shell-btn" data-size="sm" href={`/settings/roles/new?copy=${role.id}`}>
              {c("copy")}
              <span className="sr-only"> {role.name}</span>
            </Link>
            <button
              type="button"
              className="shell-btn"
              data-size="sm"
              onClick={() =>
                void askFirst(t("deleteRoleQuestion", { name: role.name }), c("delete")).then((yes) => yes && remove.run(role.id))
              }
            >
              {c("delete")}
              <span className="sr-only"> {role.name}</span>
            </button>
          </li>
        ))}
      </ul>
    </Card>
  );
}

/** What applies to every regular user, whatever roles they have. */
function Everyone({ data }: { data: RolesData }) {
  const t = useT("settings");
  const c = useT("common");
  const save = useSave(
    (change: Partial<Pick<RolesData, "baselineRoleId" | "removeCreated">>) =>
      request("/api/access", {
        method: "PATCH",
        body: { baselineRoleId: data.baselineRoleId, removeCreated: data.removeCreated, ...change },
      }),
    { done: c("saved"), refresh: ACCESS_KEYS },
  );
  return (
    <Card>
      <CardHeader>{t("everyoneTitle")}</CardHeader>
      <div className="ui-card-body ui-form">
        <SelectField
          label={t("baseline")}
          hint={t("baselineHint")}
          value={data.baselineRoleId ?? ""}
          disabled={save.busy}
          onChange={(id) => void save.run({ baselineRoleId: id || null })}
          options={[{ value: "", label: c("none") }, ...data.roles.map((role) => ({ value: role.id, label: role.name }))]}
        />
        <label className="ui-check">
          <input
            type="checkbox"
            checked={data.removeCreated}
            disabled={save.busy}
            onChange={(event) => void save.run({ removeCreated: event.target.checked })}
          />
          <span>
            {t("removeCreated")}
            <span className="ui-hint" style={{ display: "block" }}>
              {t("removeCreatedHint")}
            </span>
          </span>
        </label>
      </div>
    </Card>
  );
}
