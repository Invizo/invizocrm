"use client";

import { X } from "lucide-react";
import { LinkPicker } from "@/components/crm/records/link-picker";
import { PARTS, type Part } from "@/lib/deals/words";
import { useT } from "@/lib/i18n/client";

export type DealPerson = { contactId: string; name: string; part: Part };

/** Contacts of a deal and what each is in it. */
export function PeopleEditor({ value, onChange }: { value: DealPerson[]; onChange: (value: DealPerson[]) => void }) {
  const t = useT("deals");
  const r = useT("records");
  // A second buyer is likelier than a second seller, and either can be changed in the same row.
  const next = PARTS.find((part) => !value.some((person) => person.part === part)) ?? "buyer";
  return (
    <div className="ui-field">
      {value.length ? (
        <ul className="deal-people">
          {value.map((person, index) => (
            <li key={`${person.contactId}${index}`}>
              <span>{person.name}</span>
              <select
                className="ui-input"
                aria-label={t("partOf", { name: person.name })}
                value={person.part}
                onChange={(event) =>
                  onChange(value.map((entry, at) => (at === index ? { ...entry, part: event.target.value as Part } : entry)))
                }
              >
                {PARTS.map((part) => (
                  <option key={part} value={part}>
                    {t(`part_${part}`)}
                  </option>
                ))}
              </select>
              <button
                type="button"
                className="shell-icon-btn"
                data-variant="ghost"
                aria-label={r("remove", { name: person.name })}
                onClick={() => onChange(value.filter((_, at) => at !== index))}
              >
                <X size={16} strokeWidth={1.75} aria-hidden />
              </button>
            </li>
          ))}
        </ul>
      ) : null}
      <LinkPicker
        label={t("addPerson")}
        slug="contacts"
        optional
        value={[]}
        onChange={([chosen]) => chosen && onChange([...value, { contactId: chosen.id, name: chosen.name, part: next }])}
      />
    </div>
  );
}
