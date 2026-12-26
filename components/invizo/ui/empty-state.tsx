import type { ReactNode } from "react";

/** Says why there is nothing and names the action that changes it. */
export function EmptyState({ title, body, action }: { title: string; body: ReactNode; action?: ReactNode; icon?: ReactNode }) {
  return (
    <div className="ui-state">
      <h2>{title}</h2>
      <p>{body}</p>
      {action}
    </div>
  );
}
