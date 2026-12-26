"use client";

import { useState } from "react";
import { useT } from "@/lib/i18n/client";

const NEW = "__new";
type Collection = { id: string; title: string };

/** Choose a collection, or make the missing one without leaving the article. */
export function CollectionField({
  websiteId,
  collections,
  value,
  onChange,
}: {
  websiteId: number;
  collections: Collection[];
  value: string;
  onChange: (id: string) => void;
}) {
  const t = useT("supportAdmin");
  const [made, setMade] = useState<Collection[]>([]);
  const [adding, setAdding] = useState(false);
  const [name, setName] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const all = [...collections, ...made.filter((m) => !collections.some((c) => c.id === m.id))];

  async function create() {
    const title = name.trim();
    if (!title || busy) return;
    setBusy(true);
    setError(null);
    try {
      const response = await fetch("/api/support/help/collections", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ websiteId, title }),
      });
      const data = await response.json().catch(() => ({}));
      if (!response.ok) return setError(data.error ?? t("collectionCreateFailed"));
      setMade((current) => [...current, { id: data.id, title }]);
      onChange(data.id);
      setAdding(false);
      setName("");
    } catch {
      setError(t("collectionCreateFailed"));
    } finally {
      setBusy(false);
    }
  }

  return (
    <>
      <label className="support-field">
        {t("collectionLabel")}
        <select
          className="shell-select"
          value={adding ? NEW : value}
          onChange={(e) => (e.target.value === NEW ? setAdding(true) : (setAdding(false), onChange(e.target.value)))}
        >
          <option value="">{t("collectionNone")}</option>
          {all.map((c) => (
            <option key={c.id} value={c.id}>
              {c.title}
            </option>
          ))}
          <option value={NEW}>{t("collectionNew")}</option>
        </select>
      </label>
      {adding ? (
        <div className="support-btn-row">
          <input
            className="support-input support-grow"
            aria-label={t("collectionNameAria")}
            placeholder={t("collectionNamePh")}
            maxLength={80}
            autoFocus
            value={name}
            onChange={(e) => setName(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === "Enter") {
                e.preventDefault();
                void create();
              }
            }}
          />
          <button
            type="button"
            className="shell-btn"
            data-variant="primary"
            disabled={busy || !name.trim()}
            onClick={() => void create()}
          >
            {t("collectionCreate")}
          </button>
          <button
            type="button"
            className="shell-btn"
            onClick={() => {
              setAdding(false);
              setError(null);
            }}
          >
            {t("collectionCancel")}
          </button>
        </div>
      ) : null}
      {error ? (
        <p role="alert" className="support-error">
          {error}
        </p>
      ) : null}
    </>
  );
}
