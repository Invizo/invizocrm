"use client";

import Link from "next/link";
import { TableBox } from "@/components/invizo/ui/table-box";
import { useRouter } from "next/navigation";
import { useId, useState } from "react";
import { WaitingTime } from "@/components/crm/waiting-time";
import { Avatar, Card, PageHeader, StatusChip } from "@/components/invizo/support/layout";
import { DialogActions } from "@/components/settings/dialog-actions";
import { askFirst } from "@/components/invizo/ui/confirm";
import { SelectField, TextField } from "@/components/invizo/ui/field";
import { Modal } from "@/components/invizo/ui/modal";
import { RowMenu } from "@/components/invizo/ui/row-menu";
import { request } from "@/lib/http/client";
import { useSave } from "@/lib/http/use-save";
import { useT } from "@/lib/i18n/client";
import { MAX_CAPACITY, SUPPORT_LEVELS, type CapabilityGroup, type SupportLevel } from "@/lib/support/permissions";
import type { supportAdmin } from "@/messages/en/supportAdmin";

type Key = keyof typeof supportAdmin;
type Status = "ONLINE" | "BUSY" | "AWAY" | "OFFLINE";

export type TeamRow = {
  userId: string;
  name: string;
  email: string | null;
  isAdmin: boolean;
  /** Null for someone who lost their level and still holds conversations. */
  level: SupportLevel | null;
  status: Status;
  open: number;
  capacity: number;
  customCapacity: number | null;
  /** Conversations that return to the shared queue when this person's access ends. */
  unsolved: number;
  byWebsite: { name: string; open: number }[];
  responsibleFor: string[];
  /** ISO time of the oldest conversation still waiting for an answer. */
  oldestUnanswered: string | null;
  /** Whether the viewer may change this person's level and end their access. */
  mayChange: boolean;
};

type Capability = { key: string; group: CapabilityGroup; label: string; builtIn: Record<SupportLevel, boolean> } & Record<
  SupportLevel,
  boolean
>;

type Props = {
  rows: TeamRow[];
  /** People of the workspace without support access. */
  others: { id: string; name: string }[];
  capabilities: Capability[];
  editableLevels: SupportLevel[];
  /** Capabilities the viewer may switch on for a level. */
  grantable: string[];
  canManage: boolean;
  /** Whether the workspace has more than one website. */
  several: boolean;
};

const LEVELS: Record<SupportLevel, { name: Key; about: Key }> = {
  manager: { name: "teamLevelManager", about: "teamAboutManager" },
  agent: { name: "teamLevelAgent", about: "teamAboutAgent" },
  junior: { name: "teamLevelJunior", about: "teamAboutJunior" },
};

const GROUPS: { id: CapabilityGroup; label: Key }[] = [
  { id: "conversations", label: "teamGroupConversations" },
  { id: "content", label: "teamGroupContent" },
  { id: "setup", label: "teamGroupSetup" },
];

const STATUS: Record<Status, { label: Key; tone: "ok" | "warn" | "off" }> = {
  ONLINE: { label: "teamStatusOnline", tone: "ok" },
  BUSY: { label: "teamStatusBusy", tone: "warn" },
  AWAY: { label: "teamStatusAway", tone: "off" },
  OFFLINE: { label: "teamStatusOffline", tone: "off" },
};

const CAPABILITIES: Record<string, Key> = {
  replyOwn: "teamCapReplyOwn",
  escalate: "teamCapEscalate",
  handleAny: "teamCapHandleAny",
  takeEscalated: "teamCapTakeEscalated",
  assignOthers: "teamCapAssignOthers",
  editMacros: "teamCapEditMacros",
  editHelp: "teamCapEditHelp",
  editBotSources: "teamCapEditBotSources",
  viewWidget: "teamCapViewWidget",
  viewWorkload: "teamCapViewWorkload",
  editBot: "teamCapEditBot",
  editWidget: "teamCapEditWidget",
  editSettings: "teamCapEditSettings",
  manageWebsites: "teamCapManageWebsites",
  manageTeam: "teamCapManageTeam",
};

function useLevelOptions() {
  const t = useT("supportAdmin");
  return SUPPORT_LEVELS.map((level) => ({ value: level, label: t(LEVELS[level].name) }));
}

/** The support team: who is on it, what they carry and what each level may do. */
export function TeamView({ rows, others, capabilities, editableLevels, grantable, canManage, several }: Props) {
  const t = useT("supportAdmin");
  const [adding, setAdding] = useState(false);
  const [editing, setEditing] = useState<TeamRow | null>(null);
  const add = canManage ? (
    <button type="button" className="shell-btn" data-variant="primary" onClick={() => setAdding(true)}>
      {t("teamAdd")}
    </button>
  ) : null;
  return (
    <div className="support-page">
      <PageHeader title={t("teamTitle")} sub={t("teamSub")} canEdit={canManage} editors={t("teamEditors")} actions={add} />
      {adding ? <AddPerson others={others} onClose={() => setAdding(false)} /> : null}
      {editing ? <EditPerson row={editing} onClose={() => setEditing(null)} /> : null}
      {rows.length === 0 ? (
        <Card title={t("teamEmptyTitle")} sub={t(canManage ? "teamEmptyManage" : "teamEmptyView")} />
      ) : (
        <>
          <TeamTable rows={rows} canManage={canManage} several={several} onEdit={setEditing} />
          <p className="support-muted">{t(several ? "teamNoteSeveral" : "teamNoteSingle")}</p>
        </>
      )}
      <Levels rows={rows} capabilities={capabilities} editable={editableLevels} grantable={grantable} />
    </div>
  );
}

function TeamTable({
  rows,
  canManage,
  several,
  onEdit,
}: {
  rows: TeamRow[];
  canManage: boolean;
  several: boolean;
  onEdit: (row: TeamRow) => void;
}) {
  const t = useT("supportAdmin");
  const router = useRouter();
  const end = useSave((row: TeamRow) => request<{ released: number }>(`/api/support/team/${row.userId}`, { method: "DELETE" }), {
    done: ({ released }, row) =>
      released ? t("teamEndedReleased", { name: row.name, count: released }) : t("teamEnded", { name: row.name }),
    onDone: () => router.refresh(),
  });
  const ask = async (row: TeamRow) => {
    const returned = row.unsolved ? t("teamReturnedSome", { count: row.unsolved }) : t("teamReturnedNone");
    if (await askFirst(t("teamEndConfirm", { name: row.name, returned }), t("teamEnd"))) end.run(row);
  };
  return (
    <TableBox>
      <table className="shell-table crm-table">
        <thead>
          <tr>
            <th scope="col">{t("teamColPerson")}</th>
            <th scope="col">{t("teamColLevel")}</th>
            <th scope="col">{t("teamColOpen")}</th>
            <th scope="col">{t("teamColWaiting")}</th>
            <th scope="col">{t("teamColResponsible")}</th>
            {canManage ? (
              <th scope="col">
                <span className="sr-only">{t("teamColActions")}</span>
              </th>
            ) : null}
          </tr>
        </thead>
        <tbody>
          {rows.map((row) => (
            <tr key={row.userId}>
              <td data-main>
                <span className="support-team-who">
                  <Avatar name={row.name} />
                  <span>
                    <strong>{row.name}</strong>{" "}
                    <StatusChip tone={STATUS[row.status].tone}>{t(STATUS[row.status].label)}</StatusChip>
                    {row.email && row.email !== row.name ? <span className="support-team-sub">{row.email}</span> : null}
                  </span>
                </span>
              </td>
              <td data-label={t("teamColLevel")}>
                {row.isAdmin ? t("teamAdministrator") : row.level ? t(LEVELS[row.level].name) : t("teamNoLevel")}
              </td>
              <td data-label={t("teamColOpen")} data-wrap>
                <Link href={`/support/inbox?website=all&assignee=${encodeURIComponent(row.userId)}`} className="link num">
                  {t("teamOpenOfCapacity", { open: row.open, capacity: row.capacity })}
                </Link>
                {row.capacity > 0 && row.open >= row.capacity ? <span className="support-team-sub">{t("teamFull")}</span> : null}
                {several && row.byWebsite.length ? (
                  <span className="support-team-sub">
                    {row.byWebsite.map((entry) => `${entry.name} ${entry.open}`).join(", ")}
                  </span>
                ) : null}
              </td>
              <td data-label={t("teamColWaiting")}>
                {row.oldestUnanswered ? (
                  <WaitingTime since={row.oldestUnanswered} />
                ) : (
                  <span className="muted">{t("teamNobody")}</span>
                )}
              </td>
              <td data-label={t("teamColResponsible")} data-wrap>
                {row.responsibleFor.length ? (
                  row.responsibleFor.join(", ")
                ) : (
                  <span className="muted">{t("teamEveryWebsite")}</span>
                )}
              </td>
              {canManage ? (
                <td data-actions>
                  <RowMenu
                    label={t("teamActionsFor", { name: row.name })}
                    actions={[
                      { label: t(row.mayChange ? "teamEdit" : "teamEditCapacity"), onSelect: () => onEdit(row) },
                      ...(row.mayChange && row.level
                        ? [{ label: t("teamEnd"), onSelect: () => void ask(row), danger: true }]
                        : []),
                    ]}
                  />
                </td>
              ) : null}
            </tr>
          ))}
        </tbody>
      </table>
    </TableBox>
  );
}

function AddPerson({ others, onClose }: { others: Props["others"]; onClose: () => void }) {
  const t = useT("supportAdmin");
  const c = useT("common");
  const router = useRouter();
  const levels = useLevelOptions();
  const [person, setPerson] = useState("");
  const [level, setLevel] = useState<SupportLevel>("agent");
  const name = others.find((entry) => entry.id === person)?.name ?? "";
  const save = useSave(() => request(`/api/support/team/${person}`, { method: "PATCH", body: { level } }), {
    done: t("teamAdded", { name, level: t(LEVELS[level].name) }),
    onDone: () => {
      onClose();
      router.refresh();
    },
  });
  return (
    <Modal title={t("teamAdd")} onClose={onClose}>
      {others.length === 0 ? (
        <div className="ui-form">
          <p>{t("teamAddNobody")}</p>
          <div className="ui-actions" data-align="end">
            <button type="button" className="shell-btn" onClick={onClose}>
              {c("close")}
            </button>
          </div>
        </div>
      ) : (
        <form
          className="ui-form"
          onSubmit={(event) => {
            event.preventDefault();
            save.run(undefined);
          }}
        >
          <SelectField
            label={t("teamColPerson")}
            value={person}
            onChange={setPerson}
            options={[{ value: "", label: t("teamChoosePerson") }, ...others.map(({ id, name }) => ({ value: id, label: name }))]}
            hint={t("teamAddHint")}
          />
          <SelectField
            label={t("teamColLevel")}
            value={level}
            onChange={(value) => setLevel(value as SupportLevel)}
            options={levels}
            hint={t(LEVELS[level].about)}
          />
          {save.error ? (
            <p role="alert" className="support-error">
              {save.error.message}
            </p>
          ) : null}
          <DialogActions onClose={onClose} label={t("teamAdd")} disabled={!person || save.busy} />
        </form>
      )}
    </Modal>
  );
}

function EditPerson({ row, onClose }: { row: TeamRow; onClose: () => void }) {
  const t = useT("supportAdmin");
  const router = useRouter();
  const levels = useLevelOptions();
  const [level, setLevel] = useState<SupportLevel | "">(row.level ?? "");
  const [capacity, setCapacity] = useState(row.customCapacity === null ? "" : String(row.customCapacity));
  const wanted = capacity.trim();
  const wrong = wanted !== "" && (!/^\d+$/.test(wanted) || Number(wanted) > MAX_CAPACITY);
  const save = useSave(
    async () => {
      if (row.mayChange && level && level !== row.level)
        await request(`/api/support/team/${row.userId}`, { method: "PATCH", body: { level } });
      const maxOpenChats = wanted ? Number(wanted) : null;
      if (maxOpenChats !== row.customCapacity)
        await request("/api/support/capacity", { method: "PUT", body: { userId: row.userId, maxOpenChats } });
    },
    {
      done: t("teamSavedPerson", { name: row.name }),
      onDone: () => {
        onClose();
        router.refresh();
      },
    },
  );
  return (
    <Modal title={row.name} onClose={onClose}>
      <form
        className="ui-form"
        onSubmit={(event) => {
          event.preventDefault();
          if (!wrong) save.run(undefined);
        }}
      >
        {row.mayChange ? (
          <SelectField
            label={t("teamColLevel")}
            value={level}
            onChange={(value) => setLevel(value as SupportLevel)}
            options={row.level ? levels : [{ value: "", label: t("teamNoLevel") }, ...levels]}
            hint={level ? t(LEVELS[level].about) : undefined}
          />
        ) : (
          <p>{t(row.isAdmin ? "teamAdminNote" : "teamSelf")}</p>
        )}
        <TextField
          label={t("teamCapacity")}
          value={capacity}
          onChange={setCapacity}
          inputMode="numeric"
          placeholder={String(row.capacity)}
          hint={t("teamCapacityHint")}
          error={wrong ? t("teamCapacityInvalid") : undefined}
        />
        {save.error ? (
          <p role="alert" className="support-error">
            {save.error.message}
          </p>
        ) : null}
        <DialogActions onClose={onClose} disabled={save.busy} />
      </form>
    </Modal>
  );
}

/** What each level may do. A change applies to everyone who has the level. */
function Levels({
  rows,
  capabilities,
  editable,
  grantable,
}: {
  rows: TeamRow[];
  capabilities: Capability[];
  editable: SupportLevel[];
  grantable: string[];
}) {
  const t = useT("supportAdmin");
  const [level, setLevel] = useState<SupportLevel>("junior");
  const [table, setTable] = useState(capabilities);
  const holders = rows.filter((row) => row.level === level && !row.isAdmin).length;
  return (
    <Card title={t("teamLevelsTitle")} sub={t("teamLevelsSub")}>
      <div className="shell-segment" role="group" aria-label={t("teamColLevel")}>
        {SUPPORT_LEVELS.toReversed().map((id) => (
          <button key={id} type="button" aria-pressed={level === id} onClick={() => setLevel(id)}>
            {t(LEVELS[id].name)}
          </button>
        ))}
      </div>
      <p className="support-muted">
        {t(LEVELS[level].about)} {holders ? t("teamHolders", { count: holders }) : t("teamHoldersNone")}
      </p>
      <LevelRights
        key={level}
        level={level}
        table={table}
        editable={editable.includes(level)}
        grantable={grantable}
        onSaved={setTable}
      />
    </Card>
  );
}

function LevelRights({
  level,
  table,
  editable,
  grantable,
  onSaved,
}: {
  level: SupportLevel;
  table: Capability[];
  editable: boolean;
  grantable: string[];
  onSaved: (table: Capability[]) => void;
}) {
  const t = useT("supportAdmin");
  const heading = useId();
  const saved = Object.fromEntries(table.map((row) => [row.key, row[level]]));
  const [values, setValues] = useState(saved);
  const dirty = table.some((row) => values[row.key] !== saved[row.key]);
  const refused = (row: Capability) => !saved[row.key] && !grantable.includes(row.key);
  // A right the viewer cannot give stays as it is when going back to the built-in set.
  const builtIn = Object.fromEntries(
    table.map((row) => [row.key, row.builtIn[level] && refused(row) ? values[row.key] : row.builtIn[level]]),
  );
  const custom = table.some((row) => values[row.key] !== builtIn[row.key]);
  const save = useSave(
    () => {
      const column = Object.fromEntries(table.filter((row) => row.key !== "replyOwn").map((row) => [row.key, values[row.key]]));
      return request<{ capabilities: Capability[] }>("/api/support/team/roles", {
        method: "PUT",
        body: { roles: { [level]: column } },
      });
    },
    { done: t("teamLevelSaved"), onDone: ({ capabilities }) => onSaved(capabilities) },
  );
  return (
    <>
      {editable ? null : <p className="support-muted">{t(level === "manager" ? "teamManagerLocked" : "teamLevelsLocked")}</p>}
      <div className="support-cap-groups">
        {GROUPS.map((group) => (
          <div key={group.id} role="group" aria-labelledby={`${heading}-${group.id}`} className="support-cap-group">
            <p id={`${heading}-${group.id}`}>{t(group.label)}</p>
            <ul>
              {table
                .filter((row) => row.group === group.id)
                .map((row) => {
                  const always = row.key === "replyOwn";
                  const on = always || values[row.key];
                  const name = CAPABILITIES[row.key] ? t(CAPABILITIES[row.key]) : row.label;
                  if (!editable)
                    return (
                      <li key={row.key} data-ok={on}>
                        <span className="support-cap-answer">{t(always ? "teamAlways" : on ? "teamYes" : "teamNo")}</span>
                        <span>{name}</span>
                      </li>
                    );
                  const note = always
                    ? t("teamAlways")
                    : refused(row)
                      ? t("teamRefused")
                      : on !== row.builtIn[level]
                        ? t("teamChangedBuiltIn")
                        : null;
                  return (
                    <li key={row.key}>
                      <label className="support-caps-box">
                        <input
                          type="checkbox"
                          checked={on}
                          disabled={always || refused(row) || save.busy}
                          onChange={(event) => setValues({ ...values, [row.key]: event.target.checked })}
                        />
                        <span>
                          {name}
                          {note ? <small>{note}</small> : null}
                        </span>
                      </label>
                    </li>
                  );
                })}
            </ul>
          </div>
        ))}
      </div>
      {save.error ? (
        <p role="alert" className="support-error">
          {save.error.message}
        </p>
      ) : null}
      {editable ? (
        <div className="support-btn-row">
          <button
            type="button"
            className="shell-btn"
            data-variant="primary"
            disabled={save.busy || !dirty}
            onClick={() => save.run(undefined)}
          >
            {t("teamSaveLevel", { level: t(LEVELS[level].name) })}
          </button>
          {dirty ? (
            <button type="button" className="shell-btn" disabled={save.busy} onClick={() => setValues(saved)}>
              {t("teamDiscard")}
            </button>
          ) : null}
          {custom ? (
            <button type="button" className="shell-btn" disabled={save.busy} onClick={() => setValues(builtIn)}>
              {t("teamBackBuiltIn")}
            </button>
          ) : null}
        </div>
      ) : null}
      {level === "junior" ? <p className="support-muted">{t("teamJuniorNote")}</p> : null}
    </>
  );
}
