"use client";

import Link from "next/link";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useState } from "react";
import { CallForm } from "@/components/crm/calendar/call-form";
import { momentFrom, partsOf } from "@/components/crm/calendar/shared";
import { useNow } from "@/components/crm/use-now";
import { useColleagues } from "@/components/crm/records/shared";
import { useFormat, useOffers, useWorkspace } from "@/components/invizo/layout/workspace-context";
import { Card } from "@/components/invizo/ui/card";
import { askFirst } from "@/components/invizo/ui/confirm";
import { EmptyState } from "@/components/invizo/ui/empty-state";
import { Field, SelectField, TextField } from "@/components/invizo/ui/field";
import { FilterChip } from "@/components/invizo/ui/filter-chip";
import { LoadError } from "@/components/invizo/ui/load-error";
import { Modal } from "@/components/invizo/ui/modal";
import { PageHeader } from "@/components/invizo/ui/page-header";
import { RowMenu, type RowAction } from "@/components/invizo/ui/row-menu";
import { useToast } from "@/components/invizo/ui/toast";
import { DialogActions } from "@/components/settings/dialog-actions";
import type { TaskView } from "@/lib/calendar/tasks";
import { PRIORITIES } from "@/lib/calendar/words";
import { request } from "@/lib/http/client";
import { useSave } from "@/lib/http/use-save";
import { useT } from "@/lib/i18n/client";

export function TasksPage() {
  const t = useT("calendar");
  const c = useT("common");
  const offers = useOffers();
  const colleagues = useColleagues();
  const [person, setPerson] = useState<string | null>("me");
  const [state, setState] = useState<"open" | "done">("open");
  const [adding, setAdding] = useState(false);
  const query = new URLSearchParams({ state, ...(person && { person }) });
  const list = useQuery({
    queryKey: ["tasks", query.toString()],
    queryFn: () => request<{ tasks: TaskView[] }>(`/api/tasks?${query}`),
  });
  const tasks = list.data?.tasks;
  const add = offers("task:create") ? (
    <button type="button" className="shell-btn" data-variant="primary" onClick={() => setAdding(true)}>
      {t("addTask")}
    </button>
  ) : null;
  return (
    <div className="crm-page">
      <PageHeader title={t("tasks")} actions={add} />
      <div className="crm-filters">
        <div className="shell-segment" role="group" aria-label={t("state")}>
          {(["open", "done"] as const).map((entry) => (
            <button key={entry} type="button" aria-pressed={state === entry} onClick={() => setState(entry)}>
              {t(entry === "open" ? "openTasks" : "doneTasks")}
            </button>
          ))}
        </div>
        <FilterChip
          label={t("person")}
          value={person}
          onChange={setPerson}
          options={[
            { value: "me", label: t("me") },
            ...(colleagues.data?.people ?? []).map((entry) => ({ value: entry.id, label: entry.name })),
          ]}
        />
      </div>
      {list.isError && !tasks ? (
        <LoadError
          message={`${c("loadFailed", { what: t("tasks") })} ${c("loadFailedWhy")}`}
          onRetry={() => void list.refetch()}
        />
      ) : !tasks ? (
        <p role="status">{c("loading")}</p>
      ) : tasks.length ? (
        <Card>
          <TaskRows tasks={tasks} />
        </Card>
      ) : (
        <EmptyState
          title={t(state === "open" ? "tasksEmpty" : "tasksEmptyDone")}
          body={t(state === "open" ? "tasksEmptyBody" : "tasksEmptyDoneBody")}
        />
      )}
      {adding ? <TaskForm onClose={() => setAdding(false)} /> : null}
    </div>
  );
}

/** Tasks with a box to finish them. Finishing can be taken back from the message for a few seconds. */
export function TaskRows({ tasks }: { tasks: TaskView[] }) {
  const t = useT("calendar");
  const c = useT("common");
  const format = useFormat();
  const notify = useToast();
  const client = useQueryClient();
  const colleagues = useColleagues();
  const now = useNow();
  const { userId } = useWorkspace();
  const [editing, setEditing] = useState<TaskView | null>(null);
  const [calling, setCalling] = useState<TaskView | null>(null);
  const refresh = [["tasks"], ["timeline"], ["today"]];
  const reload = () => Promise.all(refresh.map((queryKey) => client.invalidateQueries({ queryKey })));
  const finish = useSave(
    ({ task, done }: { task: TaskView; done: boolean }) => request(`/api/tasks/${task.id}`, { method: "PATCH", body: { done } }),
    {
      refresh,
      onDone: (_, { task, done }) => {
        if (done)
          notify(t("taskDone", { name: task.name }), "success", {
            label: t("undo"),
            run: () => void request(`/api/tasks/${task.id}`, { method: "PATCH", body: { done: false } }).then(reload),
          });
      },
    },
  );
  const remove = useSave((id: string) => request(`/api/tasks/${id}`, { method: "DELETE" }), { done: t("taskDeleted"), refresh });
  const nameOf = (id: string) => colleagues.data?.people.find((person) => person.id === id)?.name;
  return (
    <>
      <ul className="ui-rows">
        {tasks.map((task) => {
          const late = !task.doneAt && task.dueAt !== null && Date.parse(task.dueAt) < now;
          const actions: RowAction[] = [
            ...(task.can.edit ? [{ label: c("edit"), onSelect: () => setEditing(task) }] : []),
            ...(task.can.edit &&
            task.kind === "call" &&
            !task.doneAt &&
            task.record &&
            ["lead", "contact"].includes(task.record.type)
              ? [{ label: t("logCall"), onSelect: () => setCalling(task) }]
              : []),
            ...(task.can.delete
              ? [
                  {
                    label: c("delete"),
                    danger: true,
                    onSelect: async () => {
                      if (await askFirst(t("deleteTaskQuestion", { name: task.name }), c("delete"))) void remove.run(task.id);
                    },
                  },
                ]
              : []),
          ];
          return (
            <li key={task.id} className="task-row">
              <label className="ui-check task-check">
                <input
                  type="checkbox"
                  checked={task.doneAt !== null}
                  disabled={!task.can.edit || finish.busy}
                  aria-label={t(task.doneAt ? "reopen" : "complete", { name: task.name })}
                  onChange={(event) => void finish.run({ task, done: event.target.checked })}
                />
              </label>
              <div className="task-text">
                <strong>{task.kind === "call" ? `${t("kind_call")}: ${task.name}` : task.name}</strong>
                <span className="task-facts">
                  <span className={late ? "task-late" : "muted"}>
                    {task.doneAt
                      ? t("doneAt", { time: format.dateTime(task.doneAt) })
                      : task.dueAt
                        ? t(late ? "overdue" : "dueAt", { time: format.dateTime(task.dueAt) })
                        : t("noDue")}
                  </span>
                  {task.priority === "HIGH" && !task.doneAt ? <strong>{t("priority_HIGH")}</strong> : null}
                  {task.record ? (
                    <Link className="link" href={`/${task.record.slug}/${task.record.id}`}>
                      {task.record.name}
                    </Link>
                  ) : null}
                  {task.assignedToId !== userId ? (
                    <span className="muted">{task.assignedToId ? nameOf(task.assignedToId) : t("nobody")}</span>
                  ) : null}
                </span>
                {task.notes ? <p className="crm-note">{task.notes}</p> : null}
              </div>
              <RowMenu label={`${c("moreActions")}: ${task.name}`} actions={actions} />
            </li>
          );
        })}
      </ul>
      {editing ? <TaskForm task={editing} onClose={() => setEditing(null)} /> : null}
      {calling?.record ? <CallForm record={calling.record} taskId={calling.id} onClose={() => setCalling(null)} /> : null}
    </>
  );
}

export function TaskForm({
  task,
  record,
  kind = "task",
  onClose,
}: {
  task?: TaskView;
  /** The record the task is about. */
  record?: { type: string; id: string; name: string };
  kind?: "task" | "call";
  onClose: () => void;
}) {
  const t = useT("calendar");
  const { timeZone, userId } = useWorkspace();
  const offers = useOffers();
  const colleagues = useColleagues();
  const due = task?.dueAt ? partsOf(new Date(task.dueAt), timeZone) : null;
  const [values, setValues] = useState({
    name: task?.name ?? (kind === "call" && record ? record.name : ""),
    kind: task?.kind ?? kind,
    day: due?.day ?? "",
    time: due?.time ?? "09:00",
    priority: task?.priority ?? "NORMAL",
    notes: task?.notes ?? "",
    assignedToId: task ? (task.assignedToId ?? "") : userId,
  });
  const set = (key: keyof typeof values) => (value: string) => setValues((now) => ({ ...now, [key]: value }));
  const save = useSave(
    () => {
      const { day, time, assignedToId, ...rest } = values;
      const body = {
        ...rest,
        dueAt: momentFrom(day, time || "09:00", timeZone)?.toISOString() ?? null,
        ...((task ? (task.assignedToId ?? "") : userId) !== assignedToId && { assignedToId: assignedToId || null }),
        ...(record && !task && { recordType: record.type, recordId: record.id }),
      };
      return request(task ? `/api/tasks/${task.id}` : "/api/tasks", { method: task ? "PATCH" : "POST", body });
    },
    {
      quiet: true,
      done: t(task ? "taskSaved" : "taskAdded"),
      refresh: [["tasks"], ["timeline"], ["today"]],
      onDone: onClose,
    },
  );
  return (
    <Modal title={t(task ? "editTask" : values.kind === "call" ? "planCall" : "addTask")} onClose={onClose}>
      <form
        className="ui-form"
        noValidate
        onSubmit={(event) => {
          event.preventDefault();
          void save.run();
        }}
      >
        <TextField label={t("taskName")} value={values.name} onChange={set("name")} error={save.fields.name} />
        <div className="ui-form-row">
          <TextField
            label={t("dueDay")}
            optional
            type="date"
            value={values.day}
            onChange={set("day")}
            error={save.fields.dueAt}
          />
          <TextField
            label={t("dueTime")}
            type="time"
            step={300}
            value={values.time}
            onChange={set("time")}
            disabled={!values.day}
          />
        </div>
        <div className="ui-form-row">
          <SelectField
            label={t("priority")}
            value={values.priority}
            onChange={set("priority")}
            options={PRIORITIES.map((value) => ({ value, label: t(`priority_${value}`) }))}
          />
          <SelectField
            label={t("taskKind")}
            value={values.kind}
            onChange={set("kind")}
            options={(["task", "call"] as const).map((value) => ({ value, label: t(`kind_${value}`) }))}
          />
        </div>
        {offers("assign") ? (
          <SelectField
            label={t("assignedTo")}
            value={values.assignedToId}
            onChange={set("assignedToId")}
            options={[
              { value: "", label: t("nobody") },
              ...(colleagues.data?.people ?? [])
                .filter((person) => person.assignable || person.id === values.assignedToId)
                .map((person) => ({ value: person.id, label: person.name })),
            ]}
          />
        ) : null}
        <Field label={t("notes")} optional>
          {(ids) => (
            <textarea {...ids} className="ui-input" value={values.notes} onChange={(event) => set("notes")(event.target.value)} />
          )}
        </Field>
        {save.error && !Object.keys(save.fields).length ? (
          <p className="ui-error" role="alert">
            {save.error.message}
          </p>
        ) : null}
        <DialogActions onClose={onClose} disabled={save.busy} />
      </form>
    </Modal>
  );
}
