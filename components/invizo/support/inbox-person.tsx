"use client";

import Link from "next/link";
import { useQuery } from "@tanstack/react-query";
import { useState } from "react";
import { AddressPlate } from "@/components/crm/address-plate";
import { EventDialog } from "@/components/crm/calendar/event-dialog";
import { EventForm } from "@/components/crm/calendar/event-form";
import { TaskForm } from "@/components/crm/calendar/task-list";
import { LinkPicker, type Linked } from "@/components/crm/records/link-picker";
import { statusTone } from "@/components/crm/records/shared";
import { useFormat } from "@/components/invizo/layout/workspace-context";
import { PanelCard, Row } from "@/components/invizo/support/inbox-panel-card";
import { Field, SelectField, TextField } from "@/components/invizo/ui/field";
import { Modal } from "@/components/invizo/ui/modal";
import { LoadError } from "@/components/invizo/ui/load-error";
import { RowMenu } from "@/components/invizo/ui/row-menu";
import { DialogActions } from "@/components/settings/dialog-actions";
import type { EventView } from "@/lib/calendar/events";
import { request } from "@/lib/http/client";
import { useSave } from "@/lib/http/use-save";
import { useT } from "@/lib/i18n/client";
import { LEAD_WANTS } from "@/lib/records/definitions";
import type { ConversationPerson } from "@/lib/support/conversation-person";
import type { InboxDetail } from "@/lib/support/inbox-types";

const STATUS_KEY = { OPEN: "statusOpen", PENDING: "statusPending", SOLVED: "statusSolved" } as const;
const ALL = "conversation-person";

/** Asked again when the visitor leaves new details or someone links a person. */
function usePerson(detail: InboxDetail) {
  return useQuery({
    queryKey: [ALL, detail.id, detail.personId, detail.propertyId, detail.requesterEmail, detail.requesterPhone],
    queryFn: () => request<ConversationPerson>(`/api/support/tickets/${detail.id}/person`),
    // A new link or address loads the panel again: what is shown, and a form that is open, stays until it arrives.
    placeholderData: (shown, from) => (from?.queryKey[1] === detail.id ? shown : undefined),
  });
}

/** The property the visitor wrote about. */
export function AskedAbout({ detail }: { detail: InboxDetail }) {
  const t = useT("support");
  const r = useT("records");
  const c = useT("common");
  const format = useFormat();
  const home = usePerson(detail).data?.home;
  if (!detail.propertyId || !home) return null;
  return (
    <div className="support-asked-about">
      <h3>{t("askedAbout")}</h3>
      <AddressPlate
        street={home.name}
        area={home.area}
        status={home.status ? r(`status_${home.status}`) : undefined}
        tone={home.status ? statusTone(home.status) : undefined}
        price={home.price ? format.price(home.price, home.currency, home.purpose) : t("noPrice")}
        photo={home.photo}
        noPhoto={c("noPhoto")}
        href={home.id ? `/properties/${home.id}` : undefined}
      />
      {home.addressHidden ? <p className="support-muted">{t("addressHidden")}</p> : null}
    </div>
  );
}

/** Who the visitor is in the CRM, and what can be done for them without leaving the conversation. */
export function PersonCard({ detail }: { detail: InboxDetail }) {
  const t = useT("support");
  const c = useT("common");
  const [open, setOpen] = useState<"lead" | "find" | "viewing" | "task" | null>(null);
  const [viewing, setViewing] = useState<string | null>(null);
  const [editing, setEditing] = useState<EventView | null>(null);
  const found = usePerson(detail);
  const link = useSave(
    (person: { slug: "leads" | "contacts"; id: string } | null) =>
      request(`/api/support/tickets/${detail.id}/person`, { method: "PATCH", body: { person } }),
    { refresh: [[ALL, detail.id]], done: (_, person) => t(person ? "personLinked" : "personUnlinked"), onDone: () => close() },
  );
  const close = () => setOpen(null);
  const data = found.data;
  const person = data?.person;
  const linked = person ? { id: person.id, name: person.name } : null;
  return (
    <PanelCard
      cardKey="person"
      title={t("cardPerson")}
      actions={
        data?.may.link && (person || data.hidden) ? (
          <RowMenu
            label={t("personMenu")}
            actions={[
              { label: t("personOther"), onSelect: () => setOpen("find") },
              { label: t("personUnlink"), onSelect: () => void link.run(null) },
            ]}
          />
        ) : null
      }
    >
      {data ? (
        <>
          {person ? (
            <Known person={person} />
          ) : (
            <p className="support-muted">
              {t(data.hidden ? "personHidden" : data.suggestions.length ? "personGuess" : "personNone")}
            </p>
          )}
          {data.suggestions.length ? (
            <ul className="support-nav-list support-guesses">
              {data.suggestions.map((match) => (
                <li key={match.id}>
                  <span>
                    <Link className="support-link" href={`/${match.slug}/${match.id}`}>
                      {match.name}
                    </Link>
                    <small>
                      {t(match.slug === "leads" ? "kindLead" : "kindContact")}, {match.through}
                    </small>
                  </span>
                  {data.may.link ? (
                    <button
                      type="button"
                      className="shell-btn"
                      data-size="sm"
                      disabled={link.busy}
                      aria-label={t("personLinkTo", { name: match.name })}
                      onClick={() => void link.run({ slug: match.slug, id: match.id })}
                    >
                      {t("personLink")}
                    </button>
                  ) : null}
                </li>
              ))}
            </ul>
          ) : null}
          <div className="support-btn-row">
            {data.may.createLead ? (
              <button
                type="button"
                className="shell-btn"
                data-size="sm"
                data-variant={data.suggestions.length ? undefined : "primary"}
                onClick={() => setOpen("lead")}
              >
                {t("leadCreate")}
              </button>
            ) : null}
            {data.may.link && !person && !data.hidden ? (
              <button type="button" className="shell-btn" data-size="sm" onClick={() => setOpen("find")}>
                {t("personFind")}
              </button>
            ) : null}
            {data.may.book ? (
              <button type="button" className="shell-btn" data-size="sm" onClick={() => setOpen("viewing")}>
                {t("bookViewing")}
              </button>
            ) : null}
            {data.may.task ? (
              <button type="button" className="shell-btn" data-size="sm" onClick={() => setOpen("task")}>
                {t("addTask")}
              </button>
            ) : null}
          </div>
          <Background data={data} onViewing={setViewing} />
          {viewing ? (
            <EventDialog
              id={viewing}
              onClose={() => setViewing(null)}
              onEdit={(event) => {
                setViewing(null);
                setEditing(event);
              }}
            />
          ) : null}
          {editing ? <EventForm event={editing} onClose={() => setEditing(null)} onSaved={() => void found.refetch()} /> : null}
          {open === "lead" ? <LeadForm detail={detail} known={data.known} onClose={close} /> : null}
          {open === "find" ? <FindPerson busy={link.busy} onClose={close} onChoose={(choice) => void link.run(choice)} /> : null}
          {open === "viewing" && person && linked ? (
            <EventForm
              from={{
                type: "VIEWING",
                ticketId: detail.id,
                contacts: person.slug === "contacts" ? [linked] : [],
                leadId: person.slug === "leads" ? person.id : undefined,
                property: data.home?.id ? { id: data.home.id, name: data.home.name } : undefined,
              }}
              onClose={close}
              onSaved={() => void found.refetch()}
            />
          ) : null}
          {open === "task" && person && linked ? (
            <TaskForm record={{ type: person.slug === "leads" ? "lead" : "contact", ...linked }} onClose={close} />
          ) : null}
        </>
      ) : found.isError ? (
        <LoadError message={c("loadFailed", { what: t("cardPerson") })} onRetry={() => void found.refetch()} />
      ) : (
        <p className="support-muted" role="status">
          {c("loading")}
        </p>
      )}
    </PanelCard>
  );
}

function Known({ person }: { person: NonNullable<ConversationPerson["person"]> }) {
  const t = useT("support");
  return (
    <dl className="support-kv">
      <Row k={t(person.slug === "leads" ? "kindLead" : "kindContact")}>
        <Link className="support-link" href={`/${person.slug}/${person.id}`}>
          {person.name}
        </Link>
      </Row>
      {person.email ? (
        <Row k={t("kEmail")}>
          <a className="support-link" href={`mailto:${person.email}`}>
            {person.email}
          </a>
        </Row>
      ) : null}
      {person.phone ? (
        <Row k={t("kPhone")}>
          <a className="support-link" href={`tel:${person.phone}`}>
            {person.phone}
          </a>
        </Row>
      ) : null}
      <Row k={t("kAgent")}>{person.agent ?? t("nobodyYet")}</Row>
    </dl>
  );
}

/** Requests, deals, viewings and earlier conversations of this person. Kinds without anything are left out. */
function Background({ data, onViewing }: { data: ConversationPerson; onViewing: (id: string) => void }) {
  const t = useT("support");
  const r = useT("records");
  const format = useFormat();
  return (
    <>
      {data.viewings.length ? (
        <section className="support-background">
          <h3>{t("viewings")}</h3>
          <ul>
            {data.viewings.map((viewing) => (
              <li key={viewing.id}>
                <button type="button" className="support-link" onClick={() => onViewing(viewing.id)}>
                  {viewing.property ?? viewing.name}
                </button>
                <small>
                  {format.dateTime(viewing.startsAt)}
                  {viewing.status === "PLANNED" ? null : `, ${t(viewing.status === "DONE" ? "viewingDone" : "viewingCancelled")}`}
                </small>
              </li>
            ))}
          </ul>
        </section>
      ) : null}
      {data.related.map((group) => (
        <section key={group.label} className="support-background">
          <h3>{r(group.label)}</h3>
          <ul>
            {group.records.map((record) => (
              <li key={record.id}>
                <Link className="support-link" href={`/${group.slug}/${record.id}`}>
                  {record.name}
                </Link>
              </li>
            ))}
          </ul>
        </section>
      ))}
      {data.earlier.length ? (
        <section className="support-background">
          <h3>{t("earlier")}</h3>
          <ul>
            {data.earlier.map((conversation) => (
              <li key={conversation.id}>
                <Link className="support-link" href={`/support/inbox?ticket=${conversation.id}`}>
                  {conversation.subject}
                </Link>
                <small>
                  {conversation.reference}, {t(STATUS_KEY[conversation.status])}, {format.ago(conversation.at)}
                </small>
              </li>
            ))}
          </ul>
        </section>
      ) : null}
    </>
  );
}

function LeadForm({ detail, known, onClose }: { detail: InboxDetail; known: ConversationPerson["known"]; onClose: () => void }) {
  const t = useT("support");
  const r = useT("records");
  const c = useT("common");
  const [form, setForm] = useState({ ...known, wants: "" });
  const save = useSave(
    () =>
      request<{ id: string }>(`/api/support/tickets/${detail.id}/person`, {
        method: "POST",
        body: { ...form, wants: form.wants || null },
      }),
    {
      refresh: [
        [ALL, detail.id],
        ["records", "leads"],
      ],
      done: t("leadCreated"),
      onDone: onClose,
      quiet: true,
    },
  );
  const set = (field: keyof typeof form) => (value: string) => setForm({ ...form, [field]: value });
  const unplaced = save.error && !Object.keys(save.fields).length ? save.error.message : null;
  return (
    <Modal title={t("leadCreate")} onClose={onClose} maxWidth={480}>
      <form
        className="ui-form"
        noValidate
        onSubmit={(event) => {
          event.preventDefault();
          void save.run();
        }}
      >
        <TextField label={t("fName")} value={form.name} onChange={set("name")} error={save.fields.name} autoFocus />
        <TextField label={t("kEmail")} type="email" value={form.email} onChange={set("email")} error={save.fields.email} />
        <TextField label={t("kPhone")} type="tel" value={form.phone} onChange={set("phone")} error={save.fields.phone} />
        <SelectField
          label={t("fWants")}
          value={form.wants}
          onChange={set("wants")}
          error={save.fields.wants}
          options={[
            { value: "", label: t("wantsUnknown") },
            ...LEAD_WANTS.map((wants) => ({ value: wants, label: r(`wants_${wants}`) })),
          ]}
        />
        <Field label={t("fMessage")} optional error={save.fields.message}>
          {(ids) => (
            <textarea
              {...ids}
              className="ui-input"
              rows={4}
              value={form.message}
              onChange={(event) => set("message")(event.target.value)}
            />
          )}
        </Field>
        {unplaced ? (
          <p className="ui-error" role="alert">
            {unplaced}
          </p>
        ) : null}
        <DialogActions onClose={onClose} label={save.busy ? c("saving") : t("leadCreate")} disabled={save.busy} />
      </form>
    </Modal>
  );
}

function FindPerson({
  busy,
  onChoose,
  onClose,
}: {
  busy: boolean;
  onChoose: (person: { slug: "leads" | "contacts"; id: string }) => void;
  onClose: () => void;
}) {
  const t = useT("support");
  const [slug, setSlug] = useState<"contacts" | "leads">("contacts");
  const [chosen, setChosen] = useState<Linked[]>([]);
  return (
    <Modal title={t("personFind")} onClose={onClose} maxWidth={480}>
      <form
        className="ui-form"
        onSubmit={(event) => {
          event.preventDefault();
          if (chosen[0]) onChoose({ slug, id: chosen[0].id });
        }}
      >
        <div className="shell-segment" role="group" aria-label={t("personKind")}>
          {(["contacts", "leads"] as const).map((kind) => (
            <button
              key={kind}
              type="button"
              aria-pressed={slug === kind}
              onClick={() => {
                setSlug(kind);
                setChosen([]);
              }}
            >
              {t(kind === "leads" ? "kindLead" : "kindContact")}
            </button>
          ))}
        </div>
        <LinkPicker
          key={slug}
          label={t(slug === "leads" ? "kindLead" : "kindContact")}
          slug={slug}
          value={chosen}
          onChange={setChosen}
          single
        />
        <DialogActions onClose={onClose} label={t("personLink")} disabled={busy || !chosen.length} />
      </form>
    </Modal>
  );
}
