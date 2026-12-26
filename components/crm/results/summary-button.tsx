"use client";

import { useState } from "react";
import { Modal } from "@/components/invizo/ui/modal";
import { DialogActions } from "@/components/settings/dialog-actions";
import { PickList } from "@/components/settings/pick-list";
import { request } from "@/lib/http/client";
import { useSave } from "@/lib/http/use-save";
import { useT } from "@/lib/i18n/client";
import type { EnquiryResults } from "@/lib/results/results";

/** Who gets the results of the month before by email. */
export function SummaryButton({ data }: { data: EnquiryResults }) {
  const t = useT("results");
  const [open, setOpen] = useState(false);
  return (
    <>
      <button type="button" className="shell-btn" onClick={() => setOpen(true)}>
        {t("summary")}
      </button>
      {open ? <SummaryDialog data={data} onClose={() => setOpen(false)} /> : null}
    </>
  );
}

function SummaryDialog({ data, onClose }: { data: EnquiryResults; onClose: () => void }) {
  const t = useT("results");
  const known = new Set(data.people.map((person) => person.id));
  const [chosen, setChosen] = useState(data.summaryTo.filter((id) => known.has(id)));
  const save = useSave(() => request("/api/results/settings", { method: "PATCH", body: { summaryTo: chosen } }), {
    ...{ done: t("summarySaved"), refresh: [["results"]], onDone: onClose, quiet: true },
  });
  return (
    <Modal title={t("summary")} maxWidth={440} onClose={onClose}>
      <form
        className="ui-form"
        onSubmit={(event) => {
          event.preventDefault();
          void save.run();
        }}
      >
        <PickList
          legend={t("summaryWho")}
          hint={t("summaryHint")}
          items={data.people}
          chosen={chosen}
          onChange={setChosen}
          empty=""
        />
        {save.error ? (
          <p className="ui-error" role="alert">
            {save.error.message}
          </p>
        ) : null}
        <DialogActions onClose={onClose} disabled={save.busy} />
      </form>
    </Modal>
  );
}
