"use client";

import { Fragment, useState } from "react";
import { TableBox } from "@/components/invizo/ui/table-box";
import { PasswordField } from "@/components/auth/password-field";
import { useFormat, useWorkspace } from "@/components/invizo/layout/workspace-context";
import { Avatar } from "@/components/invizo/ui/avatar";
import { Card } from "@/components/invizo/ui/card";
import { CardHeader } from "@/components/invizo/ui/card-header";
import { askFirst } from "@/components/invizo/ui/confirm";
import { TextField } from "@/components/invizo/ui/field";
import { Modal } from "@/components/invizo/ui/modal";
import { PageHeader } from "@/components/invizo/ui/page-header";
import { QueryState } from "@/components/invizo/ui/query-state";
import { RowMenu, type RowAction } from "@/components/invizo/ui/row-menu";
import { StatusPill } from "@/components/invizo/ui/status-pill";
import { AccessReport } from "@/components/settings/access-report";
import { DialogActions } from "@/components/settings/dialog-actions";
import { MembershipFields, type Membership } from "@/components/settings/membership-fields";
import {
  ACCESS_KEYS,
  PEOPLE_KEY,
  usePeople,
  useRoles,
  useTeams,
  type RolesData,
  type TeamRow,
} from "@/components/settings/queries";
import { request } from "@/lib/http/client";
import { useSave } from "@/lib/http/use-save";
import { useT } from "@/lib/i18n/client";
import type { InvitationRow, PersonRow } from "@/lib/workspace/people";

type Dialog = { kind: "invite" } | { kind: "change" | "access" | "logIn"; person: PersonRow } | null;

export function PeopleSettings() {
  const t = useT("settings");
  const [dialog, setDialog] = useState<Dialog>(null);
  const people = usePeople();
  const roles = useRoles();
  const teams = useTeams();
  const close = () => setDialog(null);
  return (
    <>
      <PageHeader
        title={t("peopleTitle")}
        subtitle={t("peopleBody")}
        actions={
          <button type="button" className="shell-btn" data-variant="primary" onClick={() => setDialog({ kind: "invite" })}>
            {t("invite")}
          </button>
        }
      />
      <QueryState query={people} what={t("people")}>
        {(data) => (
          <>
            {data.invitations.length ? <Invitations invitations={data.invitations} /> : null}
            <PeopleTable people={data.people} roles={roles.data} teams={teams.data?.teams} onDialog={setDialog} />
          </>
        )}
      </QueryState>
      {dialog?.kind === "invite" ? <InviteDialog onClose={close} /> : null}
      {dialog?.kind === "change" ? <ChangeDialog person={dialog.person} onClose={close} /> : null}
      {dialog?.kind === "access" ? <AccessReport person={dialog.person} onClose={close} /> : null}
      {dialog?.kind === "logIn" ? <LogInAsDialog person={dialog.person} onClose={close} /> : null}
    </>
  );
}

function PeopleTable({
  people,
  roles,
  teams,
  onDialog,
}: {
  people: PersonRow[];
  roles: RolesData | undefined;
  teams: TeamRow[] | undefined;
  onDialog: (dialog: Dialog) => void;
}) {
  const t = useT("settings");
  const s = useT("shell");
  const c = useT("common");
  const { userId } = useWorkspace();
  const setActive = useSave(
    ({ person, active }: { person: PersonRow; active: boolean }) =>
      request(`/api/people/${person.id}`, { method: "PATCH", body: { active } }),
    {
      refresh: [PEOPLE_KEY],
      done: (_, { person, active }) => t(active ? "reactivated" : "deactivated", { name: person.name }),
    },
  );
  const sendLink = useSave((person: PersonRow) => request(`/api/people/${person.id}/password-link`, { method: "POST" }), {
    done: (_, person) => t("passwordLinkSent", { email: person.email ?? "" }),
  });
  const stopTwoStep = useSave((person: PersonRow) => request(`/api/people/${person.id}/two-step`, { method: "DELETE" }), {
    refresh: [PEOPLE_KEY],
    done: (_, person) => t("twoStepStoppedFor", { name: person.name }),
  });
  const ask = (question: string, action: string, go: () => void, tone: "danger" | "plain" = "danger") =>
    void askFirst(question, action, tone).then((yes) => yes && go());

  const actionsOf = (person: PersonRow): RowAction[] => {
    const { name } = person;
    if (!person.active) return [{ label: t("reactivate"), onSelect: () => void setActive.run({ person, active: true }) }];
    const self = person.id === userId;
    return [
      { label: t("changeAccess"), onSelect: () => onDialog({ kind: "change", person }) },
      { label: t("seeAccess"), onSelect: () => onDialog({ kind: "access", person }) },
      ...(self
        ? []
        : [
            {
              label: t("passwordLink"),
              onSelect: () =>
                ask(
                  t("passwordLinkQuestion", { name, email: person.email ?? "" }),
                  t("passwordLinkSend"),
                  () => void sendLink.run(person),
                  "plain",
                ),
            },
            ...(person.twoStep
              ? [
                  {
                    label: t("twoStepStop"),
                    onSelect: () => ask(t("twoStepStopQuestion", { name }), t("twoStepStop"), () => void stopTwoStep.run(person)),
                  },
                ]
              : []),
            ...(person.kind === "REGULAR" ? [{ label: t("logInAs"), onSelect: () => onDialog({ kind: "logIn", person }) }] : []),
            {
              label: t("deactivate"),
              danger: true,
              onSelect: () =>
                ask(t("deactivateQuestion", { name }), t("deactivate"), () => void setActive.run({ person, active: false })),
            },
          ]),
    ];
  };
  const names = (ids: string[] | undefined, from: { id: string; name: string }[] | undefined) =>
    from
      ?.filter((entry) => ids?.includes(entry.id))
      .map((entry) => entry.name)
      .join(", ");
  return (
    <TableBox>
      <table className="shell-table crm-table">
        <thead>
          <tr>
            <th scope="col">{t("name")}</th>
            <th scope="col">{t("roles")}</th>
            <th scope="col">{t("teams")}</th>
            <th scope="col">{t("twoStep")}</th>
            <th scope="col">
              <span className="sr-only">{c("moreActions")}</span>
            </th>
          </tr>
        </thead>
        <tbody>
          {people.map((person) => (
            <tr key={person.id}>
              <td data-main>
                <span className="person-cell">
                  <Avatar name={person.name} />
                  <span style={{ minWidth: 0 }}>
                    <strong style={{ fontWeight: 600 }}>{person.name}</strong>{" "}
                    {person.id === userId ? <span className="muted">({c("you")})</span> : null}{" "}
                    {person.active ? null : <StatusPill>{t("inactive")}</StatusPill>}
                    <span className="muted" style={{ display: "block", fontSize: 13, overflowWrap: "break-word" }}>
                      {/* A narrow column breaks the address after the @, not inside a word */}
                      {person.email?.split("@").map((part, index) => (
                        <Fragment key={index}>
                          {index ? (
                            <>
                              @<wbr />
                            </>
                          ) : null}
                          {part}
                        </Fragment>
                      ))}
                    </span>
                  </span>
                </span>
              </td>
              <td data-label={t("roles")}>
                {person.kind === "ADMIN" ? s("kindADMIN") : names(person.roleIds, roles?.roles) || t("noOwnRole")}
              </td>
              <td data-label={t("teams")}>{names(person.teamIds, teams) || c("none")}</td>
              <td data-label={t("twoStep")}>{t(person.twoStep ? "on" : "off")}</td>
              <td data-actions>
                <RowMenu label={t("actionsFor", { name: person.name })} actions={actionsOf(person)} />
              </td>
            </tr>
          ))}
        </tbody>
      </table>
    </TableBox>
  );
}

function Invitations({ invitations }: { invitations: InvitationRow[] }) {
  const t = useT("settings");
  const s = useT("shell");
  const format = useFormat();
  const resend = useSave((id: string) => request(`/api/people/invitations/${id}`, { method: "POST" }), {
    done: t("resent"),
    refresh: [PEOPLE_KEY],
  });
  const cancel = useSave((id: string) => request(`/api/people/invitations/${id}`, { method: "DELETE" }), {
    done: t("inviteCancelled"),
    refresh: [PEOPLE_KEY],
  });
  return (
    <Card>
      <CardHeader>{t("invitations")}</CardHeader>
      <ul className="ui-rows">
        {invitations.map((invitation) => (
          <li key={invitation.id}>
            <span style={{ flex: 1, minWidth: 180, overflowWrap: "anywhere" }}>
              {invitation.email}
              <span className="muted" style={{ display: "block", fontSize: 13 }}>
                {s(`kind${invitation.kind}`)}.{" "}
                {invitation.expired ? t("inviteExpired") : t("inviteExpires", { when: format.ago(invitation.expiresAt) })}
              </span>
            </span>
            <button
              type="button"
              className="shell-btn"
              data-size="sm"
              disabled={resend.busy}
              onClick={() => void resend.run(invitation.id)}
            >
              {t("resend")}
            </button>
            <button
              type="button"
              className="shell-btn"
              data-size="sm"
              onClick={() =>
                void askFirst(t("cancelInviteQuestion", { email: invitation.email }), t("cancelInvite")).then(
                  (yes) => yes && cancel.run(invitation.id),
                )
              }
            >
              {t("cancelInvite")}
            </button>
          </li>
        ))}
      </ul>
    </Card>
  );
}

const NEW_PERSON: Membership = { kind: "REGULAR", roleIds: [], teamIds: [], defaultTeamId: null };

function InviteDialog({ onClose }: { onClose: () => void }) {
  const t = useT("settings");
  const [email, setEmail] = useState("");
  const [membership, setMembership] = useState(NEW_PERSON);
  const send = useSave(() => request("/api/people/invitations", { body: { email, ...membership } }), {
    done: t("inviteSent", { email }),
    refresh: [PEOPLE_KEY],
    onDone: onClose,
    quiet: true,
  });
  return (
    <Modal title={t("inviteTitle")} onClose={onClose} maxWidth={480}>
      <form
        className="ui-form"
        onSubmit={(event) => {
          event.preventDefault();
          void send.run();
        }}
      >
        <TextField
          label={t("email")}
          type="email"
          value={email}
          onChange={setEmail}
          required
          autoFocus
          error={send.fields.email ?? send.error?.message}
        />
        <Choices value={membership} onChange={setMembership} fields={send.fields}>
          <DialogActions onClose={onClose} label={t("inviteSend")} disabled={send.busy} />
        </Choices>
      </form>
    </Modal>
  );
}

function ChangeDialog({ person, onClose }: { person: PersonRow; onClose: () => void }) {
  const t = useT("settings");
  const [membership, setMembership] = useState<Membership>({
    kind: person.kind,
    roleIds: person.roleIds ?? [],
    teamIds: person.teamIds ?? [],
    defaultTeamId: person.defaultTeamId ?? null,
  });
  const save = useSave(() => request(`/api/people/${person.id}`, { method: "PATCH", body: membership }), {
    done: t("accessSaved", { name: person.name }),
    refresh: ACCESS_KEYS,
    onDone: onClose,
    quiet: true,
  });
  return (
    <Modal title={t("changeAccessTitle", { name: person.name })} onClose={onClose} maxWidth={480}>
      <form
        className="ui-form"
        onSubmit={(event) => {
          event.preventDefault();
          void save.run();
        }}
      >
        <Choices value={membership} onChange={setMembership} fields={save.fields}>
          {save.error ? (
            <div className="ui-notice" data-tone="danger" role="alert">
              {save.error.message}
            </div>
          ) : null}
          <DialogActions onClose={onClose} disabled={save.busy} />
        </Choices>
      </form>
    </Modal>
  );
}

/** The access fields once roles and teams are loaded. Without them nothing can be saved, so nothing is lost by accident. */
function Choices({
  value,
  onChange,
  fields,
  children,
}: {
  value: Membership;
  onChange: (next: Membership) => void;
  fields: Record<string, string>;
  children: React.ReactNode;
}) {
  const t = useT("settings");
  const roles = useRoles();
  const teams = useTeams();
  return (
    <QueryState query={roles} what={t("roles")} lines={3}>
      {(rolesData) => (
        <QueryState query={teams} what={t("teams")} lines={3}>
          {(teamsData) => (
            <>
              <MembershipFields value={value} onChange={onChange} roles={rolesData} teams={teamsData.teams} fields={fields} />
              {children}
            </>
          )}
        </QueryState>
      )}
    </QueryState>
  );
}

function LogInAsDialog({ person, onClose }: { person: PersonRow; onClose: () => void }) {
  const t = useT("settings");
  const [password, setPassword] = useState("");
  const start = useSave(() => request(`/api/people/${person.id}/log-in-as`, { body: { password } }), {
    onDone: () => window.location.assign("/today"),
    quiet: true,
  });
  return (
    <Modal title={t("logInAsTitle", { name: person.name })} onClose={onClose} maxWidth={440}>
      <form
        className="ui-form"
        onSubmit={(event) => {
          event.preventDefault();
          void start.run();
        }}
      >
        <p style={{ margin: 0 }}>{t("logInAsBody")}</p>
        <PasswordField
          label={t("yourPassword")}
          value={password}
          onChange={setPassword}
          autoComplete="current-password"
          error={start.fields.password ?? start.error?.message}
        />
        <DialogActions onClose={onClose} label={t("logInAs")} disabled={start.busy || !password} />
      </form>
    </Modal>
  );
}
