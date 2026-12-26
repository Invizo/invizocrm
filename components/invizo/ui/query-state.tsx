"use client";

import type { ReactNode } from "react";
import type { UseQueryResult } from "@tanstack/react-query";
import { LoadError } from "@/components/invizo/ui/load-error";
import { RequestError } from "@/lib/http/client";
import { useT } from "@/lib/i18n/client";

/** Loading, failed or the data. A failed load never looks like an empty list. */
export function QueryState<T>({
  query,
  what,
  children,
  lines = 5,
}: {
  query: UseQueryResult<T>;
  what: string;
  children: (data: T) => ReactNode;
  lines?: number;
}) {
  const t = useT("common");
  if (query.data !== undefined) return children(query.data);
  if (query.isError) {
    const refused = query.error instanceof RequestError && query.error.status === 403;
    return (
      <LoadError
        message={`${t("loadFailed", { what })} ${refused ? query.error.message : t("loadFailedWhy")}`}
        onRetry={() => void query.refetch()}
      />
    );
  }
  return (
    <div role="status" aria-label={t("loading")} style={{ display: "grid", gap: 12, padding: 18 }}>
      {Array.from({ length: lines }, (_, line) => (
        <div key={line} className="ui-skeleton" style={{ height: 18, width: `${92 - (line % 3) * 14}%` }} />
      ))}
    </div>
  );
}
