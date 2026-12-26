"use client";

import { useState } from "react";
import { momentFrom, overlapsOf, partsOf, useSpan } from "@/components/crm/calendar/shared";
import { LinkPicker, type Linked } from "@/components/crm/records/link-picker";
import { showNotice } from "@/components/crm/records/record-form";
import { useColleagues } from "@/components/crm/records/shared";
import { useWorkspace } from "@/components/invizo/layout/workspace-context";
import { Field, SelectField, TextField } from "@/components/invizo/ui/field";
import { Modal } from "@/components/invizo/ui/modal";
import { DialogActions } from "@/components/settings/dialog-actions";
import type { EventView } from "@/lib/calendar/events";
import { addDays, clockOf, localTime, minutesOf, momentOf } from "@/lib/calendar/time";
import { EVENT_TYPES } from "@/lib/calendar/words";
import { request } from "@/lib/http/client";
import { useSave } from "@/lib/http/use-save";
import { useT } from "@/lib/i18n/client";

export type EventStart = {
  start?: Date;
  contacts?: Linked[];
  property?: Linked;
  leadId?: string;
  /** The conversation it is booked from. */
  ticketId?: string;
  type?: (typeof EVENT_TYPES)[number];
};

/** Books or changes an event. An overlap is shown first and can still be saved. */
export function EventForm({
  event,
  from = {},
  onClose,
  onSaved,
}: {
  event?: EventView;
  from?: EventStart;
  onClose: () => void;
  onSaved?: () => void;
}) {
  const t = useT("calendar");
  const { timeZone, userId } = useWorkspace();
  const colleagues = useColleagues();
  const span = useSpan();
  const [nextHour] = useState(() => {
    const next = new Date(Math.ceil(Date.now() / 3_600_000) * 3_600_000);
    const { day, minutes } = localTime(next, timeZone);
    // Nobody books a viewing at night: late in the day, start with tomorrow morning.
    if (minutes >= 480 && minutes <= 1140) return next;
    return momentOf(minutes < 480 ? day : addDays(day, 1), 600, timeZone);
  });
  const start = event ? new Date(event.startsAt) : (from.start ?? nextHour);
  const end = event ? new Date(event.endsAt) : new Date(+start + 1_800_000);
  const [type, setType] = useState<string>(event?.type ?? from.type ?? "VIEWING");
  const [day, setDay] = useState(partsOf(start, timeZone).day);
  const [begins, setBegins] = useState(partsOf(start, timeZone).time);
  const [ends, setEnds] = useState(partsOf(end, timeZone).time);
  const [name, setName] = useState(event?.name ?? "");
  const [place, setPlace] = useState(event?.place ?? "");
  const [notes, setNotes] = useState(event?.notes ?? "");
  const [agentIds, setAgents] = useState(event?.agentIds ?? [userId]);
  const [contacts, setContacts] = useState<Linked[]>(event?.contacts ?? from.contacts ?? []);
  const [property, setProperty] = useState<Linked[]>(
    event?.property ? [event.property] : !event && from.property ? [from.property] : [],
  );
  const save = useSave(
    (force: boolean) => {
      const startsAt = momentFrom(day, begins, timeZone);
      let endsAt = momentFrom(day, ends, timeZone);
      // An event that lasts over several days keeps its length.
      if (event && startsAt && partsOf(end, timeZone).day !== partsOf(start, timeZone).day)
        endsAt = new Date(+startsAt + (+end - +start));
      const body = {
        ...{ type, name, place: place || null, notes: notes || null, agentIds, force },
        ...{ startsAt: startsAt?.toISOString() ?? "", endsAt: endsAt?.toISOString() ?? "" },
        ...{ contactIds: contacts.map((entry) => entry.id), propertyId: property[0]?.id ?? null },
        ...(!event && from.leadId && { leadId: from.leadId }),
        ...(!event && from.ticketId && { ticketId: from.ticketId }),
      };
      return request(event ? `/api/events/${event.id}` : "/api/events", { method: event ? "PATCH" : "POST", body });
    },
    {
      quiet: true,
      done: event ? t("saved") : t("booked"),
      refresh: [["events"], ["event"], ["timeline"], ["today"]],
      onDone: () => {
        onSaved?.();
        onClose();
      },
    },
  );
  const overlaps = overlapsOf(save.error);
  const people = (colleagues.data?.people ?? []).filter((person) => person.assignable || agentIds.includes(person.id));
  const changeStart = (next: string) => {
    const before = minutesOf(begins);
    const after = minutesOf(next);
    const finish = minutesOf(ends);
    // The length stays when the start moves.
    if (before !== null && after !== null && finish !== null && finish > before)
      setEnds(clockOf(Math.min(after + finish - before, 1439)));
    setBegins(next);
    save.clear();
  };
  return (
    <Modal title={event ? t("editEvent") : t("addEvent")} onClose={onClose}>
      <form
        className="ui-form"
        noValidate
        onSubmit={(submit) => {
          submit.preventDefault();
          void save.run(Boolean(overlaps));
        }}
      >
        <SelectField
          label={t("type")}
          value={type}
          onChange={setType}
          options={EVENT_TYPES.map((value) => ({ value, label: t(`type_${value}`) }))}
        />
        <LinkPicker
          label={t("property")}
          slug="properties"
          single
          optional={type !== "VIEWING"}
          value={property}
          onChange={(next) => {
            setProperty(next);
            // The address follows the property unless someone typed another place.
            if (event?.place === place) setPlace("");
          }}
          error={save.fields.propertyId}
        />
        <div className="cal-times">
          <TextField
            label={t("day")}
            type="date"
            value={day}
            onChange={(next) => {
              setDay(next);
              save.clear();
            }}
            error={save.fields.startsAt}
          />
          <TextField label={t("from")} type="time" step={300} value={begins} onChange={changeStart} />
          <TextField
            label={t("to")}
            type="time"
            step={300}
            value={ends}
            onChange={(next) => {
              setEnds(next);
              save.clear();
            }}
            error={save.fields.endsAt}
          />
        </div>
        <LinkPicker label={t("contacts")} slug="contacts" optional value={contacts} onChange={setContacts} />
        <fieldset className="crm-checks">
          <legend className="ui-label">{t("agents")}</legend>
          {people.map((person) => (
            <label key={person.id} className="ui-check">
              <input
                type="checkbox"
                checked={agentIds.includes(person.id)}
                onChange={(change) => {
                  setAgents(change.target.checked ? [...agentIds, person.id] : agentIds.filter((id) => id !== person.id));
                  save.clear();
                }}
              />
              {person.name}
            </label>
          ))}
          {save.fields.agentIds ? (
            <p className="ui-error" role="alert">
              {save.fields.agentIds}
            </p>
          ) : null}
        </fieldset>
        <TextField
          label={t("place")}
          optional
          hint={property.length ? t("placeHint") : undefined}
          value={place}
          onChange={setPlace}
        />
        <TextField label={t("name")} optional hint={t("nameHint")} value={name} onChange={setName} />
        <Field label={t("notes")} optional>
          {(ids) => <textarea {...ids} className="ui-input" value={notes} onChange={(change) => setNotes(change.target.value)} />}
        </Field>
        {overlaps ? (
          <div role="alert" className="crm-notice" ref={showNotice}>
            <strong>{t("overlapTitle")}</strong>
            <ul>
              {overlaps.map((entry) => (
                <li key={entry.startsAt + entry.name}>
                  {t("overlapLine", { name: entry.name, time: span(entry.startsAt, entry.endsAt) })}
                </li>
              ))}
            </ul>
          </div>
        ) : save.error && !Object.keys(save.fields).length ? (
          <p className="ui-error" role="alert">
            {save.error.message}
          </p>
        ) : null}
        <DialogActions
          onClose={onClose}
          disabled={save.busy}
          label={overlaps ? t("overlapSave") : event ? undefined : t("book")}
        />
      </form>
    </Modal>
  );
}
