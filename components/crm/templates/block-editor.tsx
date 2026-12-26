"use client";

import { useRef } from "react";
import { ArrowDown, ArrowUp, X } from "lucide-react";
import { LinkPicker, type Linked } from "@/components/crm/records/link-picker";
import { Field, TextField } from "@/components/invizo/ui/field";
import { useT } from "@/lib/i18n/client";
import { MOST_BLOCKS, MOST_HOMES, type MailBlock } from "@/lib/templates/blocks";
import { FIELD_NAMES } from "@/lib/templates/fields";

type Typed = HTMLInputElement | HTMLTextAreaElement;
const EMPTY: Record<MailBlock["type"], MailBlock> = {
  heading: { type: "heading", text: "" },
  text: { type: "text", text: "" },
  button: { type: "button", label: "", url: "" },
  homes: { type: "homes", ids: [] },
  line: { type: "line" },
};

/** Puts a value such as `{contact.name}` where the cursor is. */
export function InsertValue({ target, onChange }: { target: () => Typed | null; onChange: (text: string) => void }) {
  const t = useT("templates");
  return (
    <select
      className="ui-input mail-insert"
      aria-label={t("insert")}
      value=""
      onChange={(event) => {
        const input = target();
        if (!input) return;
        const name = `{${event.target.value}}`;
        const from = input.selectionStart ?? input.value.length;
        const next = input.value.slice(0, from) + name + input.value.slice(input.selectionEnd ?? from);
        onChange(next);
        requestAnimationFrame(() => {
          input.focus();
          input.setSelectionRange(from + name.length, from + name.length);
        });
      }}
    >
      <option value="">{t("insert")}</option>
      {FIELD_NAMES.map((name) => (
        <option key={name} value={name}>
          {t(`field_${name.replace(".", "_")}` as "field_contact_name")}
        </option>
      ))}
    </select>
  );
}

/** The parts of an email, one under the other. */
export function BlockEditor({
  blocks,
  onChange,
  errors,
  homes,
}: {
  blocks: MailBlock[];
  onChange: (blocks: MailBlock[]) => void;
  errors: Record<string, string>;
  /** While writing to a person, homes are chosen here. A template takes the home of the record it is used on. */
  homes?: { chosen: Linked[]; onChosen: (homes: Linked[]) => void };
}) {
  const t = useT("templates");
  const list = useRef<HTMLOListElement>(null);
  const set = (index: number, block: MailBlock) => onChange(blocks.map((entry, at) => (at === index ? block : entry)));
  const move = (index: number, by: number) => {
    const next = [...blocks];
    [next[index], next[index + by]] = [next[index + by], next[index]];
    onChange(next);
  };
  const inputOf = (index: number) => () =>
    list.current?.children[index]?.querySelector<Typed>("textarea, input[data-insert]") ?? null;
  return (
    <div className="ui-form">
      <ol ref={list} className="mail-blocks">
        {blocks.map((block, index) => {
          const name = t(`block_${block.type}`);
          const error = (field: string) => errors[`blocks.${index}.${field}`];
          const place = { number: index + 1, name };
          return (
            <li key={index} className="mail-block">
              <div className="mail-block-head">
                <strong>{name}</strong>
                <span className="ui-actions" style={{ flexWrap: "nowrap" }}>
                  {block.type === "heading" || block.type === "text" || block.type === "button" ? (
                    <InsertValue
                      target={inputOf(index)}
                      onChange={(text) => set(index, block.type === "button" ? { ...block, label: text } : { ...block, text })}
                    />
                  ) : null}
                  <button
                    type="button"
                    className="shell-icon-btn"
                    data-variant="ghost"
                    aria-label={t("moveUp", place)}
                    disabled={index === 0}
                    onClick={() => move(index, -1)}
                  >
                    <ArrowUp size={16} strokeWidth={1.75} aria-hidden />
                  </button>
                  <button
                    type="button"
                    className="shell-icon-btn"
                    data-variant="ghost"
                    aria-label={t("moveDown", place)}
                    disabled={index === blocks.length - 1}
                    onClick={() => move(index, 1)}
                  >
                    <ArrowDown size={16} strokeWidth={1.75} aria-hidden />
                  </button>
                  <button
                    type="button"
                    className="shell-icon-btn"
                    data-variant="ghost"
                    aria-label={t("removeBlock", place)}
                    disabled={blocks.length === 1}
                    onClick={() => onChange(blocks.filter((_, at) => at !== index))}
                  >
                    <X size={16} strokeWidth={1.75} aria-hidden />
                  </button>
                </span>
              </div>
              {block.type === "heading" ? (
                <TextField
                  label={t("headingText")}
                  data-insert
                  maxLength={200}
                  value={block.text}
                  onChange={(text) => set(index, { ...block, text })}
                  error={error("text")}
                />
              ) : block.type === "text" ? (
                <Field label={t("textText")} error={error("text")}>
                  {(ids) => (
                    <textarea
                      {...ids}
                      className="ui-input"
                      rows={6}
                      maxLength={5000}
                      value={block.text}
                      onChange={(event) => set(index, { ...block, text: event.target.value })}
                    />
                  )}
                </Field>
              ) : block.type === "button" ? (
                <>
                  <TextField
                    label={t("buttonLabel")}
                    data-insert
                    maxLength={60}
                    value={block.label}
                    onChange={(label) => set(index, { ...block, label })}
                    error={error("label")}
                  />
                  <label className="ui-check">
                    <input
                      type="checkbox"
                      checked={block.url === "{property.link}"}
                      onChange={(event) => set(index, { ...block, url: event.target.checked ? "{property.link}" : "" })}
                    />
                    {t("buttonToHome")}
                  </label>
                  {block.url === "{property.link}" ? null : (
                    <TextField
                      label={t("buttonUrl")}
                      type="url"
                      inputMode="url"
                      placeholder="https://"
                      value={block.url}
                      onChange={(url) => set(index, { ...block, url })}
                      error={error("url")}
                    />
                  )}
                </>
              ) : block.type === "homes" ? (
                homes ? (
                  <LinkPicker
                    label={t("homesChoose", { count: MOST_HOMES })}
                    slug="properties"
                    value={block.ids.flatMap((id) => homes.chosen.find((home) => home.id === id) ?? [])}
                    onChange={(next) => {
                      const kept = next.slice(0, MOST_HOMES);
                      homes.onChosen([...homes.chosen, ...kept.filter((home) => !homes.chosen.some(({ id }) => id === home.id))]);
                      set(index, { ...block, ids: kept.map((home) => home.id) });
                    }}
                    error={error("ids")}
                  />
                ) : (
                  <p className="ui-hint">{t("homesOfRecord")}</p>
                )
              ) : null}
            </li>
          );
        })}
      </ol>
      {errors.blocks ? (
        <p className="ui-error" role="alert">
          {errors.blocks}
        </p>
      ) : null}
      {blocks.length < MOST_BLOCKS ? (
        <div className="ui-actions" role="group" aria-label={t("add")}>
          <span className="muted">{t("add")}:</span>
          {(Object.keys(EMPTY) as MailBlock["type"][]).map((type) => (
            <button
              key={type}
              type="button"
              className="shell-btn"
              data-size="sm"
              onClick={() => onChange([...blocks, EMPTY[type]])}
            >
              {t(`block_${type}`)}
            </button>
          ))}
        </div>
      ) : null}
    </div>
  );
}
