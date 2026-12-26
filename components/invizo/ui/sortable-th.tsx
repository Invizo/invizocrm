import { ArrowDown, ArrowUp, ArrowUpDown } from "lucide-react";

export type SortDirection = "asc" | "desc";

/** Column header whose label is a sort button; `aria-sort` reports the current order. */
export function SortableTh({
  label,
  active,
  direction,
  onSort,
  align = "left",
}: {
  label: string;
  active: boolean;
  direction: SortDirection;
  onSort: () => void;
  align?: "left" | "right";
}) {
  const Icon = !active ? ArrowUpDown : direction === "asc" ? ArrowUp : ArrowDown;
  return (
    <th scope="col" aria-sort={active ? (direction === "asc" ? "ascending" : "descending") : "none"} style={{ textAlign: align }}>
      <button type="button" className="shell-th-button" onClick={onSort}>
        {label}
        <Icon size={13} strokeWidth={1.75} aria-hidden style={{ opacity: active ? 1 : 0.6 }} />
      </button>
    </th>
  );
}
