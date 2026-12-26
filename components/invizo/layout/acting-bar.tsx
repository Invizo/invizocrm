"use client";

import { useWorkspace } from "@/components/invizo/layout/workspace-context";
import { request } from "@/lib/http/client";
import { useSave } from "@/lib/http/use-save";
import { useT } from "@/lib/i18n/client";

/** Shown on every page while an admin is logged in as someone else, so it cannot be forgotten. */
export function ActingBar() {
  const t = useT("shell");
  const { acting, userName } = useWorkspace();
  const stop = useSave(() => request("/api/acting", { method: "DELETE" }), {
    onDone: () => window.location.assign("/settings/people"),
  });
  if (!acting) return null;
  return (
    <div className="shell-acting" role="status">
      <span>{t("actingAs", { name: userName })}</span>
      <button type="button" className="shell-btn" data-size="sm" disabled={stop.busy} onClick={() => void stop.run()}>
        {t("actingStop")}
      </button>
    </div>
  );
}
