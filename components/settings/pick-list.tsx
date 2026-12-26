"use client";

/** Several of a short list, as checkboxes under one heading. */
export function PickList({
  legend,
  hint,
  items,
  chosen,
  onChange,
  empty,
}: {
  legend: string;
  hint?: string;
  items: { id: string; name: string }[];
  chosen: readonly string[];
  onChange: (next: string[]) => void;
  empty: string;
}) {
  return (
    <fieldset className="pick-list">
      <legend className="ui-label">{legend}</legend>
      {hint ? <p className="ui-hint">{hint}</p> : null}
      {items.length === 0 ? <p className="ui-hint">{empty}</p> : null}
      <div>
        {items.map((item) => (
          <label key={item.id} className="ui-check">
            <input
              type="checkbox"
              checked={chosen.includes(item.id)}
              onChange={(event) => onChange(event.target.checked ? [...chosen, item.id] : chosen.filter((id) => id !== item.id))}
            />
            <span>{item.name}</span>
          </label>
        ))}
      </div>
    </fieldset>
  );
}
