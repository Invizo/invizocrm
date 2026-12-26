"use client";

import { useQuery } from "@tanstack/react-query";
import { useFormat } from "@/components/invizo/layout/workspace-context";
import { QueryState } from "@/components/invizo/ui/query-state";
import { browserWords } from "@/lib/auth/browser-words";
import type { SessionRow } from "@/lib/auth/sessions";
import { request } from "@/lib/http/client";
import { useSave } from "@/lib/http/use-save";
import { useT } from "@/lib/i18n/client";

/** Open sessions: the person's own, or for admins those of everyone in the workspace. */
export function SessionList({ everyone }: { everyone?: boolean }) {
  const t = useT("settings");
  const format = useFormat();
  const suffix = everyone ? "?everyone=1" : "";
  const key = ["sessions", everyone ? "everyone" : "mine"];
  const query = useQuery({ queryKey: key, queryFn: () => request<{ sessions: SessionRow[] }>(`/api/sessions${suffix}`) });
  const end = useSave((session: SessionRow) => request(`/api/sessions/${session.id}${suffix}`, { method: "DELETE" }), {
    done: t("sessionEnded"),
    refresh: [["sessions"]],
  });
  return (
    <QueryState query={query} what={t("sessionsTitle")} lines={3}>
      {({ sessions }) => (
        <ul className="ui-rows">
          {sessions.map((session) => {
            const browser = browserWords(session.browser) ?? t("unknownBrowser");
            return (
              <li key={session.id}>
                <span style={{ flex: 1, minWidth: 200 }}>
                  <strong style={{ fontWeight: 600 }}>{everyone ? session.person : browser}</strong>
                  {session.current ? <span className="muted"> ({t("thisBrowser")})</span> : null}
                  <span className="muted" style={{ display: "block", fontSize: 13 }}>
                    {[everyone && browser, session.address, t(`method_${session.method}`)].filter(Boolean).join(", ")}
                  </span>
                  <span className="muted" style={{ display: "block", fontSize: 13 }}>
                    {t("sessionTimes", { start: format.dateTime(session.startedAt), seen: format.ago(session.lastSeenAt) })}
                  </span>
                </span>
                {session.current ? null : (
                  <button
                    type="button"
                    className="shell-btn"
                    data-size="sm"
                    disabled={end.busy}
                    onClick={() => void end.run(session)}
                  >
                    {t("endSession")}
                    <span className="sr-only">: {everyone ? `${session.person}, ${browser}` : browser}</span>
                  </button>
                )}
              </li>
            );
          })}
        </ul>
      )}
    </QueryState>
  );
}
