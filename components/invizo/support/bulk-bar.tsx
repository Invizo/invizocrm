"use client";

import { useRouter } from "next/navigation";
import { useState } from "react";
import type { BulkResult } from "@/lib/support/bulk-text";
import { useT } from "@/lib/i18n/client";
import { bulkSummaryText } from "@/components/invizo/support/inbox-text";
import type { InboxTeammate } from "@/lib/support/inbox-types";
import { snoozePreset, type SnoozePreset } from "@/lib/support/views";
import { SNOOZE_OPTIONS } from "@/components/invizo/support/snooze-control";
import { askFirst } from "@/components/invizo/ui/confirm";

type Change =
  | { action: "solve" | "reopen" }
  | { action: "assign"; assigneeId: string; confirmOverCapacity?: boolean }
  | { action: "tag"; tag: string }
  | { action: "snooze"; until: string };

const MAX_TAG = 32;

type Failure = { error?: string; code?: string; name?: string; open?: number; capacity?: number };

/**
 * One action for every ticked conversation. The server checks each one against this member's permissions and answers
 * with how many changed and why the rest were left; `onDone` gets that sentence.
 */
export function BulkBar({
  ids,
  team,
  onDone,
  onClear,
}: {
  ids: string[];
  team: InboxTeammate[];
  onDone: (message: string) => void;
  onClear: () => void;
}) {
  const t = useT("support");
  const router = useRouter();
  const [busy, setBusy] = useState(false);
  const [tag, setTag] = useState("");
  const [error, setError] = useState<string | null>(null);

  async function run(change: Change): Promise<void> {
    setBusy(true);
    setError(null);
    const res = await fetch("/api/support/tickets/bulk", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ ids, change }),
    }).catch(() => null);
    const data = (await res?.json().catch(() => null)) as (BulkResult & Failure) | null;
    setBusy(false);
    // The same question as a single assignment: a full agent needs the assigner's go-ahead.
    if (res?.status === 409 && data?.code === "over_capacity" && change.action === "assign") {
      if (
        await askFirst(
          t("overCapacity", { name: data.name ?? "", open: data.open ?? 0, capacity: data.capacity ?? 0 }),
          undefined,
          "plain",
        )
      )
        return run({ ...change, confirmOverCapacity: true });
      return;
    }
    if (!res?.ok || !data) return setError(data?.error ?? t("bulkOffline"));
    setTag("");
    onDone(bulkSummaryText(t, change.action, data));
    router.refresh();
  }

  return (
    <div className="support-bulk" role="group" aria-label={t("bulkGroup")}>
      <div className="support-bulk-row">
        <strong>{t("bulkSelected", { count: ids.length })}</strong>
        <button type="button" className="support-link" onClick={onClear}>
          {t("bulkClear")}
        </button>
      </div>
      <div className="support-bulk-row">
        <button type="button" className="shell-btn" disabled={busy} onClick={() => void run({ action: "solve" })}>
          {t("bulkSolve")}
        </button>
        <button type="button" className="shell-btn" disabled={busy} onClick={() => void run({ action: "reopen" })}>
          {t("bulkReopen")}
        </button>
        <button
          type="button"
          className="shell-btn"
          disabled={busy}
          onClick={() => void run({ action: "assign", assigneeId: "me" })}
        >
          {t("bulkAssignMe")}
        </button>
      </div>
      <div className="support-bulk-row">
        {team.length ? (
          <select
            aria-label={t("bulkAssignAria")}
            className="shell-select"
            value=""
            disabled={busy}
            onChange={(e) => e.target.value && void run({ action: "assign", assigneeId: e.target.value })}
          >
            <option value="">{t("bulkAssignTo")}</option>
            {team.map((member) => (
              <option key={member.id} value={member.id}>
                {member.name}
              </option>
            ))}
          </select>
        ) : null}
        <select
          aria-label={t("bulkSnoozeAria")}
          className="shell-select"
          value=""
          disabled={busy}
          onChange={(e) =>
            e.target.value && void run({ action: "snooze", until: snoozePreset(e.target.value as SnoozePreset).toISOString() })
          }
        >
          <option value="">{t("snoozeButton")}</option>
          {SNOOZE_OPTIONS.map((option) => (
            <option key={option.id} value={option.id}>
              {t(option.labelKey)}
            </option>
          ))}
        </select>
      </div>
      <form
        className="support-bulk-row"
        onSubmit={(e) => {
          e.preventDefault();
          if (tag.trim()) void run({ action: "tag", tag: tag.trim() });
        }}
      >
        <input
          className="support-input"
          aria-label={t("bulkTagAria")}
          placeholder={t("bulkTagPlaceholder")}
          value={tag}
          maxLength={MAX_TAG}
          onChange={(e) => setTag(e.target.value)}
        />
        <button type="submit" className="shell-btn" disabled={busy || !tag.trim()}>
          {t("bulkAddTag")}
        </button>
      </form>
      {error ? (
        <p role="alert" className="support-error">
          {error}
        </p>
      ) : null}
    </div>
  );
}
