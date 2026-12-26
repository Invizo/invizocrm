"use client";

import { request } from "@/lib/http/client";
import { useSave } from "@/lib/http/use-save";
import { useT } from "@/lib/i18n/client";

export function OtherWorkspaces({ workspaces }: { workspaces: { id: string; name: string }[] }) {
  const t = useT("auth");
  const open = useSave((workspaceId: string) => request("/api/workspace/switch", { body: { workspaceId } }), {
    onDone: () => window.location.assign("/today"),
  });
  if (workspaces.length === 0) return null;
  return (
    <div className="entry-company">
      <p className="ui-hint">{t("otherWorkspaces")}</p>
      {workspaces.map((workspace) => (
        <button
          key={workspace.id}
          type="button"
          className="shell-btn"
          disabled={open.busy}
          onClick={() => void open.run(workspace.id)}
        >
          {t("openWorkspace", { name: workspace.name })}
        </button>
      ))}
    </div>
  );
}
