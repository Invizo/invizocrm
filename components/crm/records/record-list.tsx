"use client";

import Link from "next/link";
import { TableBox } from "@/components/invizo/ui/table-box";
import { useRouter, useSearchParams } from "next/navigation";
import { keepPreviousData, useQuery } from "@tanstack/react-query";
import { useEffect, useMemo, useState } from "react";
import { X } from "lucide-react";
import { DealBoard } from "@/components/crm/deals/board";
import { DealFilters, Forecast } from "@/components/crm/deals/deal-filters";
import { areaFrom, areaKeys, ListMap, PhotoGrid } from "@/components/crm/properties/property-views";
import { RecordForm } from "@/components/crm/records/record-form";
import { useColleagues, useFieldLabel, useValue, type FieldAccess } from "@/components/crm/records/shared";
import { WaitingTime } from "@/components/crm/waiting-time";
import { useOffers, useWorkspace } from "@/components/invizo/layout/workspace-context";
import { askFirst } from "@/components/invizo/ui/confirm";
import { EmptyState } from "@/components/invizo/ui/empty-state";
import { SelectField, TextField } from "@/components/invizo/ui/field";
import { FilterChip } from "@/components/invizo/ui/filter-chip";
import { LoadError } from "@/components/invizo/ui/load-error";
import { Modal } from "@/components/invizo/ui/modal";
import { WaitingEnquiries } from "@/components/crm/enquiries";
import { PageHeader } from "@/components/invizo/ui/page-header";
import { SortableTh } from "@/components/invizo/ui/sortable-th";
import { DialogActions } from "@/components/settings/dialog-actions";
import { request } from "@/lib/http/client";
import { useSave } from "@/lib/http/use-save";
import { useT } from "@/lib/i18n/client";
import { DEFINITIONS, type FieldDef, type RecordDefinition } from "@/lib/records/definitions";
import type { RecordView } from "@/lib/records/engine";
import type { SavedViewRow } from "@/lib/records/views";

type Page = { rows: RecordView[]; total: number; page: number; pageSize: number };

export function RecordList({ slug, access }: { slug: RecordDefinition["slug"]; access: FieldAccess }) {
  const definition = DEFINITIONS[slug];
  const t = useT("records");
  const p = useT("properties");
  const d = useT("deals");
  const c = useT("common");
  const offers = useOffers();
  const { branches } = useWorkspace();
  const value = useValue();
  const labelOf = useFieldLabel();
  const router = useRouter();
  // The address holds what is shown, so back, reload and a shared link all give the same list.
  const params = useSearchParams();
  const colleagues = useColleagues();
  const [selected, setSelected] = useState<string[]>([]);
  const [adding, setAdding] = useState(params.has("new"));
  const [dialog, setDialog] = useState<"columns" | "filters" | "view" | "assign" | "status" | "tag" | null>(null);
  const [typed, setTyped] = useState(params.get("q") ?? "");

  const readable = definition.fields.filter((field) => access.readable.includes(field.name));
  const chosen = params.get("cols")?.split(",");
  const columns = readable.filter((field) => field.name !== "name" && (chosen ? chosen.includes(field.name) : field.column));
  // Everything that needs typing: amounts from and to, areas, features.
  const more = readable.filter(
    (field) =>
      (field.range && !["latitude", "longitude"].includes(field.name)) ||
      (field.filter && !field.options && field.kind !== "stage"),
  );
  const moreOn = more.flatMap(keysOf).filter((key) => params.get(key)).length;
  const sort = params.get("sort") ?? "createdAt";
  const dir = params.get("dir") === "asc" ? "asc" : "desc";
  // The first way to show a kind of record is the one it opens with.
  const ways = WAYS[slug] ?? ["list"];
  const show = ways.find((entry) => entry === params.get("show")) ?? ways[0];
  const area = slug === "properties" ? areaFrom((key) => params.get(key)) : null;
  const page = Number(params.get("page") ?? 1);
  const filtered = [...params.keys()].some((key) => key === "q" || key.startsWith("f."));

  const change = (next: Record<string, string | null>) => {
    const query = new URLSearchParams(window.location.search);
    if (!("page" in next)) query.delete("page");
    for (const [key, entry] of Object.entries(next)) {
      if (entry) query.set(key, entry);
      else query.delete(key);
    }
    window.history.replaceState(null, "", `?${query}`);
    setSelected([]);
  };

  useEffect(() => {
    const timer = window.setTimeout(() => {
      if (typed.trim() !== (new URLSearchParams(window.location.search).get("q") ?? "")) change({ q: typed.trim() });
    }, 250);
    return () => window.clearTimeout(timer);
  }, [typed]);

  const asked = new URLSearchParams(params.toString());
  asked.delete("cols");
  asked.delete("view");
  asked.delete("show");
  // The board has its own order and its own columns, and reads the pipeline from the address.
  if (show === "board") for (const key of ["sort", "dir", "page", ...BOARD_DECIDES]) asked.delete(key);
  const list = useQuery({
    queryKey: ["records", slug, asked.toString()],
    queryFn: () => request<Page>(`/api/records/${slug}?${asked}`),
    placeholderData: keepPreviousData,
    enabled: show !== "board",
  });
  const views = useQuery({
    queryKey: ["views", slug],
    queryFn: () => request<{ views: SavedViewRow[] }>(`/api/records/${slug}/views`),
  });
  const viewId = params.get("view");
  const view = views.data?.views.find((entry) => entry.id === viewId);

  const openView = (id: string | null) => {
    const state = views.data?.views.find((entry) => entry.id === id)?.state;
    const query = new URLSearchParams(show === ways[0] ? {} : { show });
    if (state) {
      query.set("view", id!);
      if (state.q) query.set("q", state.q);
      if (state.sort) query.set("sort", state.sort);
      if (state.dir) query.set("dir", state.dir);
      if (state.columns) query.set("cols", state.columns.join(","));
      for (const [name, entry] of Object.entries(state.filters ?? {})) query.set(`f.${name}`, entry);
    }
    setTyped(state?.q ?? "");
    setSelected([]);
    window.history.replaceState(null, "", `?${query}`);
  };

  const refresh = [["records", slug]];
  const bulk = useSave(
    (input: { action: string; value?: string }) =>
      request<{ done: number; refused: number }>(`/api/records/${slug}/bulk`, { body: { ids: selected, ...input } }),
    {
      refresh,
      done: (result) => (result.refused ? t("bulkPartly", result) : t("bulkDone", result)),
      onDone: () => {
        setSelected([]);
        setDialog(null);
      },
    },
  );
  const removeView = useSave((id: string) => request(`/api/records/${slug}/views/${id}`, { method: "DELETE" }), {
    refresh: [["views", slug]],
    onDone: () => openView(null),
  });

  const rows = list.data?.rows;
  const names = useMemo(() => new Map(colleagues.data?.people.map((person) => [person.id, person.name])), [colleagues.data]);
  const pages = list.data ? Math.max(1, Math.ceil(list.data.total / list.data.pageSize)) : 1;
  const kind = t(definition.type as "lead");
  const addLabel = t(`add${kind[0].toUpperCase()}${kind.slice(1)}` as "addLead");
  const mayAdd = offers(`${definition.type}:create`);
  const mayImport = mayAdd && !definition.noImport && offers("import");
  const maySelect = offers("massUpdate") || offers("export");
  const exportQuery = new URLSearchParams(asked);
  if (selected.length) exportQuery.set("ids", selected.join(","));
  const allSelected = Boolean(rows?.length) && rows!.every((row) => selected.includes(row.id));

  return (
    <div className="crm-page">
      <PageHeader
        title={t(slug)}
        subtitle={show === "board" ? d("boardBody") : list.data ? t("total", { count: list.data.total }) : " "}
        actions={
          <>
            {offers("export") ? (
              <a className="shell-btn" href={`/api/records/${slug}/export?${exportQuery}`} download>
                {selected.length ? t("exportSelected") : t("export")}
              </a>
            ) : null}
            {mayImport ? (
              <Link className="shell-btn" href={`/import?type=${slug}`}>
                {t("import")}
              </Link>
            ) : null}
            {mayAdd ? (
              <button type="button" className="shell-btn" data-variant="primary" onClick={() => setAdding(true)}>
                {addLabel}
              </button>
            ) : null}
          </>
        }
      />
      {slug === "leads" ? <WaitingEnquiries /> : null}
      <div className="crm-filters">
        {ways.length > 1 ? (
          <div className="shell-segment" role="group" aria-label={p("showAs")}>
            {ways.map((entry) => (
              <button
                key={entry}
                type="button"
                aria-pressed={show === entry}
                onClick={() => change({ show: entry === ways[0] ? null : entry, page: String(page) })}
              >
                {entry === "board" ? d("board") : p(`show_${entry}`)}
              </button>
            ))}
          </div>
        ) : null}
        <input
          type="search"
          className="ui-input"
          aria-label={t("search")}
          placeholder={t("search")}
          value={typed}
          onChange={(event) => setTyped(event.target.value)}
        />
        {slug === "deals" ? <DealFilters board={show === "board"} read={(key) => params.get(key)} change={change} /> : null}
        {readable
          .filter((field) => field.filter && field.options)
          .map((field) => (
            <FilterChip
              key={field.name}
              label={t(field.label as "name")}
              value={params.get(`f.${field.name}`)}
              onChange={(next) => change({ [`f.${field.name}`]: next })}
              options={field.options!.map((option) => ({
                value: option,
                label: t(`${field.name}_${option}` as "types_buyer"),
              }))}
            />
          ))}
        {more.length ? (
          <button type="button" className="shell-chip" data-active={moreOn > 0} onClick={() => setDialog("filters")}>
            {moreOn ? t("moreFiltersOn", { count: moreOn }) : t("moreFilters")}
          </button>
        ) : null}
        <FilterChip
          label={t("assignedTo")}
          value={params.get("f.assignedToId")}
          onChange={(next) => change({ "f.assignedToId": next })}
          options={[
            { value: "me", label: t("me") },
            { value: "none", label: t("nobody") },
            ...(colleagues.data?.people ?? []).map((person) => ({ value: person.id, label: person.name })),
          ]}
        />
        {branches.length || params.get("f.branch") ? (
          <FilterChip
            label={t("branch")}
            value={params.get("f.branch")}
            onChange={(next) => change({ "f.branch": next })}
            options={branches.map((branch) => ({ value: branch.id, label: branch.name }))}
          />
        ) : null}
        {area && show !== "map" ? (
          <button type="button" className="shell-chip" data-active="true" onClick={() => change(areaKeys(null))}>
            {p("mapSearched")}
            <span className="sr-only">, {p("mapAnywhere")}</span>
            <X size={14} strokeWidth={1.75} aria-hidden />
          </button>
        ) : null}
        {views.data?.views.length ? (
          <FilterChip
            label={t("savedViews")}
            value={view?.id ?? null}
            onChange={openView}
            options={views.data.views.map((entry) => ({ value: entry.id, label: entry.name }))}
          />
        ) : null}
        {show === "list" ? (
          <button type="button" className="shell-btn" data-variant="ghost" onClick={() => setDialog("columns")}>
            {t("columns")}
          </button>
        ) : null}
        <button type="button" className="shell-btn" data-variant="ghost" onClick={() => setDialog("view")}>
          {t("saveView")}
        </button>
        {view ? (
          <button
            type="button"
            className="shell-btn"
            data-variant="ghost"
            onClick={async () => {
              if (await askFirst(t("deleteViewQuestion", { name: view.name }), t("deleteView"))) void removeView.run(view.id);
            }}
          >
            {t("deleteView")}
          </button>
        ) : null}
      </div>

      {selected.length && offers("massUpdate") ? (
        <div className="ui-actions" role="region" aria-label={t("selected", { count: selected.length })}>
          <strong>{t("selected", { count: selected.length })}</strong>
          {offers("assign") ? (
            <button type="button" className="shell-btn" onClick={() => setDialog("assign")}>
              {t("assignSelected")}
            </button>
          ) : null}
          {slug === "leads" && access.writable.includes("status") ? (
            <button type="button" className="shell-btn" onClick={() => setDialog("status")}>
              {t("setStatus")}
            </button>
          ) : null}
          {access.writable.includes("tags") ? (
            <button type="button" className="shell-btn" onClick={() => setDialog("tag")}>
              {t("addTag")}
            </button>
          ) : null}
          {offers(`${definition.type}:delete`) ? (
            <button
              type="button"
              className="shell-btn"
              data-variant="danger"
              disabled={bulk.busy}
              onClick={async () => {
                if (await askFirst(t("bulkDeleteQuestion", { count: selected.length }), t("deleteRecord")))
                  void bulk.run({ action: "delete" });
              }}
            >
              {t("deleteRecord")}
            </button>
          ) : null}
          <button type="button" className="shell-btn" data-variant="ghost" onClick={() => setSelected([])}>
            {t("clearSelection")}
          </button>
        </div>
      ) : null}

      {slug === "deals" && show === "list" ? <Forecast query={forecastQuery(asked)} /> : null}
      {show === "board" ? (
        <DealBoard
          pipelineId={params.get("f.pipelineId")}
          query={asked.toString()}
          filtered={[...asked.keys()].length > 0}
          add={
            mayAdd ? (
              <button type="button" className="shell-btn" onClick={() => setAdding(true)}>
                {addLabel}
              </button>
            ) : null
          }
          onRest={(pipelineId, stageId) =>
            change({ show: "list", "f.pipelineId": pipelineId, "f.stageId": stageId, sort: "createdAt" })
          }
        />
      ) : show === "map" ? (
        <ListMap
          query={asked.toString()}
          rows={rows ?? []}
          area={area}
          onArea={(next) => change(areaKeys(next))}
          onList={() => change({ show: null })}
        />
      ) : list.isError ? (
        <LoadError message={`${c("loadFailed", { what: t(slug) })} ${c("loadFailedWhy")}`} onRetry={() => void list.refetch()} />
      ) : !rows ? (
        <p role="status">{c("loading")}</p>
      ) : rows.length === 0 ? (
        filtered ? (
          <EmptyState title={t("filteredTitle")} body={t("filteredBody")} />
        ) : (
          <EmptyState
            title={t("emptyTitle", { kind: t(slug).toLowerCase() })}
            body={t(!mayAdd ? "emptyBodyNoCreate" : mayImport ? "emptyBody" : "emptyBodyAdd")}
            action={
              mayAdd ? (
                <button type="button" className="shell-btn" onClick={() => setAdding(true)}>
                  {addLabel}
                </button>
              ) : null
            }
          />
        )
      ) : show === "photos" ? (
        <PhotoGrid rows={rows} />
      ) : (
        <TableBox busy={list.isFetching}>
          <table className="shell-table crm-table">
            <thead>
              <tr>
                {maySelect ? (
                  <th scope="col" style={{ width: 44 }}>
                    <label className="ui-check">
                      <input
                        type="checkbox"
                        aria-label={t("selectAll")}
                        checked={allSelected}
                        onChange={() => setSelected(allSelected ? [] : rows.map((row) => row.id))}
                      />
                    </label>
                  </th>
                ) : null}
                {[definition.fields[0], ...columns].map((field) =>
                  field.sort ? (
                    <SortableTh
                      key={field.name}
                      label={t(field.label as "name")}
                      active={sort === field.name}
                      direction={dir}
                      onSort={() => change({ sort: field.name, dir: sort === field.name && dir === "asc" ? "desc" : "asc" })}
                    />
                  ) : (
                    <th key={field.name} scope="col">
                      {t(field.label as "name")}
                    </th>
                  ),
                )}
                <th scope="col">{t("assignedTo")}</th>
              </tr>
            </thead>
            <tbody>
              {rows.map((row) => (
                <tr key={row.id}>
                  {maySelect ? (
                    <td data-check>
                      <label className="ui-check">
                        <input
                          type="checkbox"
                          aria-label={t("select", { name: row.name })}
                          checked={selected.includes(row.id)}
                          onChange={(event) =>
                            setSelected(
                              event.target.checked ? [...selected, row.id] : selected.filter((entry) => entry !== row.id),
                            )
                          }
                        />
                      </label>
                    </td>
                  ) : null}
                  <td data-main>
                    <Link className="link" href={`/${slug}/${row.id}`}>
                      {row.name}
                    </Link>
                    {row.values.status === "NEW" ? (
                      <>
                        {" "}
                        <WaitingTime since={row.createdAt} />
                      </>
                    ) : null}
                  </td>
                  {columns.map((field) => (
                    <td key={field.name} data-label={t(field.label as "name")}>
                      {value(field, row.values[field.name], row)}
                    </td>
                  ))}
                  <td data-label={t("assignedTo")}>{row.assignedToId ? names.get(row.assignedToId) : t("nobody")}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </TableBox>
      )}
      {pages > 1 && show !== "map" && show !== "board" ? (
        <nav className="ui-actions" aria-label={t("pageOf", { page, pages })}>
          <button type="button" className="shell-btn" disabled={page <= 1} onClick={() => change({ page: String(page - 1) })}>
            {t("previous")}
          </button>
          <span>{t("pageOf", { page, pages })}</span>
          <button type="button" className="shell-btn" disabled={page >= pages} onClick={() => change({ page: String(page + 1) })}>
            {t("next")}
          </button>
        </nav>
      ) : null}

      {adding ? (
        <RecordForm
          definition={definition}
          access={access}
          onClose={() => setAdding(false)}
          onSaved={(id) => router.push(`/${slug}/${id}`)}
        />
      ) : null}
      {dialog === "columns" ? (
        <Modal title={t("columns")} onClose={() => setDialog(null)}>
          <p>{t("columnsBody")}</p>
          <fieldset className="crm-checks">
            <legend className="ui-label">{t("columns")}</legend>
            {readable
              .filter((field) => field.name !== "name")
              .map((field) => (
                <label key={field.name} className="ui-check">
                  <input
                    type="checkbox"
                    checked={columns.some((column) => column.name === field.name)}
                    onChange={(event) => {
                      const names = columns.map((column) => column.name);
                      change({
                        cols: (event.target.checked ? [...names, field.name] : names.filter((name) => name !== field.name)).join(
                          ",",
                        ),
                      });
                    }}
                  />
                  {t(field.label as "name")}
                </label>
              ))}
          </fieldset>
        </Modal>
      ) : null}
      {dialog === "filters" ? (
        <MoreFilters
          fields={more}
          labelOf={labelOf}
          read={(key) => params.get(key) ?? ""}
          onApply={(next) => {
            change(next);
            setDialog(null);
          }}
          onClose={() => setDialog(null)}
        />
      ) : null}
      {dialog === "view" ? (
        <SaveView
          slug={slug}
          initial={view?.name ?? ""}
          state={{
            q: params.get("q") ?? undefined,
            sort,
            dir,
            columns: columns.map((column) => column.name),
            filters: Object.fromEntries(
              [...params].filter(([key]) => key.startsWith("f.")).map(([key, entry]) => [key.slice(2), entry]),
            ),
          }}
          onClose={() => setDialog(null)}
          onSaved={(id) => {
            change({ view: id });
            setDialog(null);
          }}
        />
      ) : null}
      {dialog === "assign" || dialog === "status" || dialog === "tag" ? (
        <BulkDialog
          kind={dialog}
          busy={bulk.busy}
          people={(colleagues.data?.people ?? []).filter((person) => person.assignable)}
          onClose={() => setDialog(null)}
          onApply={(entry) => void bulk.run({ action: dialog, value: entry })}
        />
      ) : null}
    </div>
  );
}

type Way = "list" | "photos" | "map" | "board";
const WAYS: Partial<Record<RecordDefinition["slug"], Way[]>> = {
  properties: ["list", "photos", "map"],
  deals: ["board", "list"],
};
const BOARD_DECIDES = ["f.pipelineId", "f.stageId", "f.outcome"];

/** The forecast covers every deal that matches, whatever the order and the page. */
function forecastQuery(asked: URLSearchParams): string {
  const query = new URLSearchParams(asked);
  for (const key of ["sort", "dir", "page"]) query.delete(key);
  return query.toString();
}

const keysOf = (field: FieldDef) => (field.range ? [`f.${field.name}Min`, `f.${field.name}Max`] : [`f.${field.name}`]);

function MoreFilters({
  fields,
  labelOf,
  read,
  onApply,
  onClose,
}: {
  fields: FieldDef[];
  labelOf: (field: FieldDef) => string;
  read: (key: string) => string;
  onApply: (next: Record<string, string>) => void;
  onClose: () => void;
}) {
  const t = useT("records");
  const keys = fields.flatMap(keysOf);
  const [values, setValues] = useState(() => Object.fromEntries(keys.map((key) => [key, read(key)])));
  const set = (key: string) => (value: string) => setValues((now) => ({ ...now, [key]: value }));
  const digits = (value: string) => value.replace(/[^\d.]/g, "");
  return (
    <Modal title={t("moreFilters")} onClose={onClose}>
      <form
        className="ui-form"
        onSubmit={(event) => {
          event.preventDefault();
          onApply(Object.fromEntries(Object.entries(values).map(([key, value]) => [key, value.trim()])));
        }}
      >
        <div className="crm-form-grid">
          {fields.map((field) => {
            const label = labelOf(field);
            if (!field.range)
              return (
                <TextField key={field.name} label={label} value={values[`f.${field.name}`]} onChange={set(`f.${field.name}`)} />
              );
            return keysOf(field).map((key, index) => (
              <div key={key} data-half>
                <TextField
                  label={t(index ? "rangeTo" : "rangeFrom", { label })}
                  inputMode="decimal"
                  value={values[key]}
                  onChange={(value) => set(key)(digits(value))}
                />
              </div>
            ));
          })}
        </div>
        <button
          type="button"
          className="shell-btn"
          style={{ alignSelf: "flex-start" }}
          onClick={() => onApply(Object.fromEntries(keys.map((key) => [key, ""])))}
        >
          {t("clearFilters")}
        </button>
        <DialogActions onClose={onClose} label={t("apply")} />
      </form>
    </Modal>
  );
}

function SaveView({
  slug,
  initial,
  state,
  onClose,
  onSaved,
}: {
  slug: string;
  initial: string;
  state: SavedViewRow["state"];
  onClose: () => void;
  onSaved: (id: string) => void;
}) {
  const t = useT("records");
  const [name, setName] = useState(initial);
  const save = useSave(() => request<{ id: string }>(`/api/records/${slug}/views`, { body: { name, state } }), {
    quiet: true,
    done: t("viewSaved"),
    refresh: [["views", slug]],
    onDone: (result) => onSaved(result.id),
  });
  return (
    <Modal title={t("saveView")} onClose={onClose}>
      <form
        className="ui-form"
        onSubmit={(event) => {
          event.preventDefault();
          void save.run();
        }}
      >
        <TextField label={t("viewName")} value={name} onChange={setName} error={save.fields.name} maxLength={60} />
        <DialogActions onClose={onClose} disabled={save.busy} />
      </form>
    </Modal>
  );
}

function BulkDialog({
  kind,
  people,
  busy,
  onClose,
  onApply,
}: {
  kind: "assign" | "status" | "tag";
  people: { id: string; name: string }[];
  busy: boolean;
  onClose: () => void;
  onApply: (value: string) => void;
}) {
  const t = useT("records");
  const [entry, setEntry] = useState("");
  const title = t(kind === "assign" ? "assignSelected" : kind === "status" ? "setStatus" : "addTag");
  const statuses = DEFINITIONS.leads.fields.find((field) => field.name === "status")!.options!;
  return (
    <Modal title={title} onClose={onClose}>
      <form
        className="ui-form"
        onSubmit={(event) => {
          event.preventDefault();
          onApply(entry);
        }}
      >
        {kind === "tag" ? (
          <TextField label={t("tag")} value={entry} onChange={setEntry} maxLength={60} required />
        ) : (
          <SelectField
            label={title}
            value={entry}
            onChange={setEntry}
            options={
              kind === "assign"
                ? [{ value: "", label: t("nobody") }, ...people.map((person) => ({ value: person.id, label: person.name }))]
                : [
                    { value: "", label: t("choose") },
                    ...statuses.map((status) => ({ value: status, label: t(`status_${status}` as "status_NEW") })),
                  ]
            }
          />
        )}
        <DialogActions onClose={onClose} label={t("apply")} disabled={busy || (kind !== "assign" && !entry)} />
      </form>
    </Modal>
  );
}
