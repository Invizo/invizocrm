"use client";

import { useRouter } from "next/navigation";
import { Card } from "@/components/invizo/ui/card";
import { CardHeader } from "@/components/invizo/ui/card-header";
import { askFirst } from "@/components/invizo/ui/confirm";
import { request } from "@/lib/http/client";
import { useSave } from "@/lib/http/use-save";
import { useT } from "@/lib/i18n/client";

const PATH = "/api/workspace/examples";

/** Records to try the CRM with, added and taken out again in one step. */
export function ExampleRecords({ there }: { there: boolean }) {
  const t = useT("settings");
  const router = useRouter();
  // Every list and page may show an example, so nothing that was loaded before stays.
  const options = { refresh: [[]], onDone: () => router.refresh() };
  const add = useSave(() => request(PATH, { method: "POST" }), { ...options, done: t("examplesAdded") });
  const remove = useSave(() => request<{ removed: number; kept: string[] }>(PATH, { method: "DELETE" }), {
    ...options,
    done: ({ kept }) => (kept.length ? t("examplesKept", { names: kept.join(", ") }) : t("examplesRemoved")),
  });
  return (
    <Card>
      <CardHeader>{t("examplesTitle")}</CardHeader>
      <div className="ui-card-body ui-form">
        <p className="crm-note muted">{t(there ? "examplesThere" : "examplesNone")}</p>
        <div>
          {there ? (
            <button
              type="button"
              className="shell-btn"
              data-variant="danger"
              disabled={remove.busy}
              onClick={() =>
                void askFirst(t("examplesRemoveQuestion"), t("examplesRemove")).then((yes) => {
                  if (yes) void remove.run();
                })
              }
            >
              {t("examplesRemove")}
            </button>
          ) : (
            <button type="button" className="shell-btn" disabled={add.busy} onClick={() => void add.run()}>
              {t("examplesAdd")}
            </button>
          )}
        </div>
      </div>
    </Card>
  );
}
